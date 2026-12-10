#!/bin/sh
# Start Claude Code with the Hamagara channel: tasks you give by phone arrive in this session.
# Use it instead of "claude" in any project folder. Arguments are passed on to claude.
CLAUDE=claude
command -v claude >/dev/null 2>&1 || CLAUDE="$HOME/.local/bin/claude"
HAMAGARA_CHANNEL=1 exec "$CLAUDE" --dangerously-load-development-channels server:hamagara "$@"
