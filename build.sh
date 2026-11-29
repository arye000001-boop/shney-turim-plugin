#!/usr/bin/env bash
# אורז את התוסף לקובץ .otzplugin (ארכיון zip) בתיקיית dist
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open(\"src/manifest.json\",encoding=\"utf-8-sig\"))[\"version\"])")
OUT="dist/shney-turim-v${VERSION}.otzplugin"
mkdir -p dist
rm -f "$OUT"
(cd src && zip -q -r -9 -X "../$OUT" .)
echo "נוצר: $OUT"
