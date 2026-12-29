#!/bin/sh
# Starts queueify. Double-click this file.
cd "$(dirname "$0")" || exit 1
./runtime/node runtime/launcher.js
status=$?
if [ "$status" -ne 0 ]; then
  echo
  echo "queueify stopped. You can close this window."
fi
exit "$status"
