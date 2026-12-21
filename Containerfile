FROM docker.io/library/ubuntu:26.04

ARG NODE_VERSION=24.24.0
ARG PYTHON_VERSION=3.12
ARG SSL_CERT_FILE
ARG CURL_CA_BUNDLE
ARG REQUESTS_CA_BUNDLE
ARG PIP_CERT

ENV DEBIAN_FRONTEND=noninteractive \
    UV_PYTHON_INSTALL_DIR=/opt/python \
    VIRTUAL_ENV=/opt/venv \
    ULTRON_PYTHON=/opt/venv/bin/python \
    ULTRON_PYTHON_EXE=/opt/venv/bin/python \
    MUJOCO_GL=egl \
    PATH="/opt/venv/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

# System dependencies matching host Ubuntu 26.04 + ultron-linux-ci.yml (GI/AT-SPI/GStreamer/PipeWire/GL/Tk)
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    xz-utils \
    dbus \
    procps \
    xdg-utils \
    python3-gi \
    python3-tk \
    gir1.2-atspi-2.0 \
    gir1.2-gtk-3.0 \
    gir1.2-gstreamer-1.0 \
    gstreamer1.0-pipewire \
    gstreamer1.0-plugins-base \
    pipewire-bin \
    wireplumber \
    alsa-utils \
    v4l-utils \
    pciutils \
    usbutils \
    speech-dispatcher \
    libegl1 \
    libgl1 \
    libgl1-mesa-dri \
    libgles2 \
    libglvnd0 \
    libgbm1 \
    tk \
    && rm -rf /var/lib/apt/lists/*

# Install Node.js matching host v24.x (>=22)
RUN arch="$(dpkg --print-architecture)" && \
    case "$arch" in \
      amd64) node_arch="x64" ;; \
      arm64) node_arch="arm64" ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac && \
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" \
      | tar -xJ -C /usr/local --strip-components=1 && \
    node -v && npm -v

# Install uv and Python 3.12 into shared paths readable by rootless UID 1000
RUN curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh && \
    uv python install "${PYTHON_VERSION}" && \
    chmod -R a+rX /opt/python

WORKDIR /work

# Copy Python manifests first so edits to source files do not invalidate dependency layers
COPY requirements.txt ./
COPY Ultrons.Execution/engines/vision/requirements.txt ./Ultrons.Execution/engines/vision/requirements.txt
COPY Ultrons.Brain/antigravity-engine/pyproject.toml ./Ultrons.Brain/antigravity-engine/pyproject.toml

RUN uv venv --python "${PYTHON_VERSION}" --seed /opt/venv && \
    uv pip install --python /opt/venv/bin/python -r requirements.txt mujoco numpy && \
    (uv pip install --python /opt/venv/bin/python -r Ultrons.Execution/engines/vision/requirements.txt --only-binary :all: || true) && \
    ln -sfn /opt/venv /work/.venv && \
    chmod -R a+rX /opt/venv

CMD ["bash"]
