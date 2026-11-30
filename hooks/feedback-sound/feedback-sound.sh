#!/bin/bash
# AI 调用 collect_feedback 前只响铃（macOS 版，对应 Windows 的 feedback-sound.bat）。
# 换铃声：覆盖同目录下的 feedback-ding.mp3 即可。
DIR="$(cd "$(dirname "$0")" && pwd)"
nohup afplay "$DIR/feedback-ding.mp3" >/dev/null 2>&1 &
echo '{"permission":"allow"}'
exit 0
