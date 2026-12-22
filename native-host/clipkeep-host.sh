#!/bin/sh
here=$(cd "$(dirname "$0")" && pwd)
ELECTRON_RUN_AS_NODE=1 exec "$here/../../MacOS/ClipKeep" "$here/host.cjs"
