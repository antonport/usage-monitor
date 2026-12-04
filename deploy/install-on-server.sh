#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="${HOME}/usage-monitor"
CONF_DIR="${HOME}/.orca/usage-monitor"
UNIT_DIR="${HOME}/.config/systemd/user"

if [ ! -f "${SCRIPT_DIR}/dist/server.js" ]; then
  echo 'Run npm ci and npm run build before installing Usage Monitor.' >&2
  exit 1
fi

mkdir -p "${TARGET_DIR}/deploy/dist/providers" "${CONF_DIR}/profiles" "${UNIT_DIR}"
chmod 700 "${CONF_DIR}" "${CONF_DIR}/profiles"
if [ "${SCRIPT_DIR}" != "$(cd "${TARGET_DIR}/deploy" && pwd)" ]; then
  cp "${SCRIPT_DIR}/dist/"*.js "${TARGET_DIR}/deploy/dist/"
  cp "${SCRIPT_DIR}/dist/providers/"*.js "${TARGET_DIR}/deploy/dist/providers/"
fi

cp "${SCRIPT_DIR}/usage-monitor-api.service" "${UNIT_DIR}/"

systemctl --user daemon-reload
systemctl --user enable --now usage-monitor-api.service
systemctl --user restart usage-monitor-api.service
