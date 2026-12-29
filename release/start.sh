#!/bin/sh
# Starts queueify: ./start.sh
cd "$(dirname "$0")" || exit 1
exec ./runtime/node runtime/launcher.js
