#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
[ -d "$HOME/.cargo/bin" ] && export PATH="$HOME/.cargo/bin:$PATH"
cd "$DIR"
cargo build --release --manifest-path "$DIR/Cargo.toml"
cp -f "$DIR/target/release/libultron_fast.so" "$DIR/libultron_fast.so"
[ -f "$DIR/target/release/ultron_pty" ] && cp -f "$DIR/target/release/ultron_pty" "$DIR/ultron_pty"
[ -f "$DIR/target/release/ultron_agent" ] && cp -f "$DIR/target/release/ultron_agent" "$DIR/ultron_agent"
echo "built libultron_fast.so via cargo ($(rustc --version))"
if [ -f /usr/include/node/node_api.h ]; then
  gcc -O3 -shared -fPIC -I/usr/include/node "$DIR/ultron_fast.c" "$DIR/target/release/libultron_fast.a" -lm -lpthread -ldl -o "$DIR/ultron_fast.node"
  echo "built ultron_fast.node linking Rust staticlib"
fi
