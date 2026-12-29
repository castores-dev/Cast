#!/bin/sh
# Started by launchd at login (scripts/mac/autostart.ts). Opens Docker Desktop if it is not running,
# then runs the coordinator's supervisor; output goes to logs/coordinator.log (10 MB, one old copy).
cd "$(dirname "$0")/../.." || exit 1
mkdir -p logs
log=logs/coordinator.log
if [ -f "$log" ] && [ "$(wc -c < "$log")" -gt 10485760 ]; then mv -f "$log" logs/coordinator.1.log; fi
exec >> "$log" 2>&1
# In the background: the coordinator itself waits for the database.
(docker info > /dev/null 2>&1 || open -g -a Docker) &
exec node src/supervisor.ts
