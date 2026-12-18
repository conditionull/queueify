#!/bin/sh
# Starts Queueify: ./start.sh
cd "$(dirname "$0")" || exit 1
exec ./runtime/node runtime/launcher.js
