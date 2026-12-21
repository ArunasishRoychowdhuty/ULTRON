#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${ULTRON_SANDBOX_IMAGE:-ultron-sandbox:ubuntu26.04}"
HOST_UID="$(id -u)"
RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$HOST_UID}"

usage() {
  cat <<'EOF'
Usage: Ultrons.Runtime/scripts/podman-sandbox.sh <command> [args...]

Commands:
  build          Build the Ubuntu 26.04 (resolute) Podman sandbox image
  test           Run preflight + Linux test suite in an isolated container
  shell          Start an interactive bash shell inside the sandbox
  run <cmd...>   Execute a command inside the sandbox
EOF
}

require_podman() {
  if ! command -v podman >/dev/null 2>&1; then
    echo "[ERROR] podman is not installed or not on PATH." >&2
    exit 1
  fi
}

build_common_args() {
  local mount_mode="$1"
  COMMON_ARGS=(
    --rm
    --userns=keep-id
    --group-add keep-groups
    -w /work
    -v "$REPO_ROOT:/work:${mount_mode}"
    -e "ULTRON_DATA_DIR=/tmp/ultron-data"
    -e "HOME=/tmp/ultron-home"
    -e "MUJOCO_GL=${MUJOCO_GL:-egl}"
  )

  HOST_GID="$(id -g)"
  local need_runtime_dir=0
  local has_display=0
  local -a runtime_mounts=()

  if [ -n "${WAYLAND_DISPLAY:-}" ] && [ -S "$RUNTIME_DIR/$WAYLAND_DISPLAY" ]; then
    COMMON_ARGS+=(-e "WAYLAND_DISPLAY=$WAYLAND_DISPLAY")
    runtime_mounts+=(-v "$RUNTIME_DIR/$WAYLAND_DISPLAY:/run/user/$HOST_UID/$WAYLAND_DISPLAY")
    need_runtime_dir=1
    has_display=1
  fi

  if [ -n "${DISPLAY:-}" ] && [ -d /tmp/.X11-unix ]; then
    COMMON_ARGS+=(
      -e "DISPLAY=$DISPLAY"
      -v /tmp/.X11-unix:/tmp/.X11-unix
    )
    if [ -n "${XAUTHORITY:-}" ] && [ -f "$XAUTHORITY" ]; then
      COMMON_ARGS+=(-e "XAUTHORITY=/tmp/.Xauthority" -v "$XAUTHORITY:/tmp/.Xauthority:ro")
    fi
    has_display=1
  fi

  if [ "$has_display" -eq 0 ]; then
    COMMON_ARGS+=(-e "ULTRON_HEADLESS=1")
  fi

  if [ -S "$RUNTIME_DIR/pipewire-0" ]; then
    runtime_mounts+=(-v "$RUNTIME_DIR/pipewire-0:/run/user/$HOST_UID/pipewire-0")
    need_runtime_dir=1
  fi

  if [ -S "$RUNTIME_DIR/pulse/native" ]; then
    COMMON_ARGS+=(-e "PULSE_SERVER=unix:/run/user/$HOST_UID/pulse/native")
    runtime_mounts+=(-v "$RUNTIME_DIR/pulse/native:/run/user/$HOST_UID/pulse/native")
    need_runtime_dir=1
  fi

  if [ -S "$RUNTIME_DIR/bus" ]; then
    COMMON_ARGS+=(-e "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$HOST_UID/bus")
    runtime_mounts+=(-v "$RUNTIME_DIR/bus:/run/user/$HOST_UID/bus")
    need_runtime_dir=1
  fi

  if [ -d "$RUNTIME_DIR/at-spi" ]; then
    runtime_mounts+=(-v "$RUNTIME_DIR/at-spi:/run/user/$HOST_UID/at-spi")
    need_runtime_dir=1
  fi

  if [ "$need_runtime_dir" -eq 1 ]; then
    # Writable XDG_RUNTIME_DIR tmpfs must be mounted before child sockets so dconf/GTK work
    COMMON_ARGS+=(
      -e "XDG_RUNTIME_DIR=/run/user/$HOST_UID"
      --mount "type=tmpfs,destination=/run/user/$HOST_UID,U=true"
      "${runtime_mounts[@]}"
    )
  fi

  for dev in /dev/dri /dev/kvm /dev/snd /dev/video0 /dev/video1; do
    if [ -e "$dev" ]; then
      COMMON_ARGS+=(--device "$dev")
    fi
  done

  # Expose host Obscura headless browser & worker binaries inside the sandbox
  local host_bin_dir="${HOME}/.local/bin"
  for bin_name in obscura obscura-worker; do
    if [ -x "$host_bin_dir/$bin_name" ]; then
      COMMON_ARGS+=(-v "$host_bin_dir/$bin_name:/usr/local/bin/$bin_name:ro")
    fi
  done
}

sandbox_prep='
  unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY
  mkdir -p /tmp/ultron-data /tmp/ultron-home/Desktop /tmp/ultron-home/Documents /tmp/ultron-home/Downloads
  rm -rf /work/.venv
  ln -s /opt/venv /work/.venv
'

cmd="${1:-}"
case "$cmd" in
  build)
    require_podman
    BUILD_ARGS=()
    if [ -n "${http_proxy:-${https_proxy:-${HTTP_PROXY:-${HTTPS_PROXY:-}}}}" ]; then
      BUILD_ARGS+=(--network=host)
      for var in http_proxy https_proxy HTTP_PROXY HTTPS_PROXY; do
        if [ -n "${!var:-}" ]; then
          BUILD_ARGS+=(--build-arg "${var}=${!var}")
        fi
      done
    fi
    if [ -n "${SSL_CERT_FILE:-}" ] && [ -f "$SSL_CERT_FILE" ]; then
      BUILD_ARGS+=(-v "$SSL_CERT_FILE:$SSL_CERT_FILE:ro")
      for var in SSL_CERT_FILE CURL_CA_BUNDLE REQUESTS_CA_BUNDLE PIP_CERT; do
        if [ -n "${!var:-}" ]; then
          BUILD_ARGS+=(--build-arg "${var}=${!var}")
        fi
      done
    fi
    exec podman build "${BUILD_ARGS[@]}" -t "$IMAGE" -f "$REPO_ROOT/Containerfile" "$REPO_ROOT"
    ;;
  test)
    require_podman
    build_common_args "O"
    exec podman run "${COMMON_ARGS[@]}" "$IMAGE" bash -lc "
      set -euo pipefail
      $sandbox_prep
      ./Ultrons.Runtime/scripts/preflight.sh && npm run test:linux
    "
    ;;
  shell)
    require_podman
    build_common_args "O"
    if [ -t 0 ] && [ -t 1 ]; then
      COMMON_ARGS+=(-it)
    fi
    exec podman run "${COMMON_ARGS[@]}" "$IMAGE" bash -lc "
      $sandbox_prep
      exec bash
    "
    ;;
  run)
    shift
    if [ $# -lt 1 ]; then
      usage >&2
      exit 1
    fi
    require_podman
    build_common_args "O"
    if [ -t 0 ] && [ -t 1 ]; then
      COMMON_ARGS+=(-it)
    fi
    exec podman run "${COMMON_ARGS[@]}" "$IMAGE" bash -lc "
      $sandbox_prep
      exec \"\$@\"
    " _ "$@"
    ;;
  -h|--help|"")
    usage
    [ -n "$cmd" ] || exit 1
    ;;
  *)
    echo "[ERROR] Unknown command: $cmd" >&2
    usage >&2
    exit 1
    ;;
esac
