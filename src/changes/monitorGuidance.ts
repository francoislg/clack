/** How worker and tester runs wait on slow work: with a `Monitor` and an ended turn, never a poll loop. */
export const MONITOR_WAITING_GUIDANCE = `WAITING ON SLOW WORK:
- To wait on something slow (a test suite, a build, a server starting), start a Monitor whose command prints one line per event you care about, then end your turn: each event wakes you with a new turn. Examples: \`npm test 2>&1 | grep --line-buffered -E "FAIL|passed"\`, \`<command>; echo "exit $?"\`, \`until curl -sf http://localhost:<port> >/dev/null; do sleep 2; done; echo ready\`.
- Do not sleep or poll in Bash, and do not use run_in_background for something you need to come back to: its completion is not awaited.
- Keep the monitor's timeout_ms within the run's remaining time, and make its command exit once it has printed what you need: nothing else stops it.
- Your run ends when you end your turn with no monitor running.`;
