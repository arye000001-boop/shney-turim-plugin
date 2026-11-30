for f in docx-export.js fontkit.umd.min.js icons.js jszip.min.js pagination-cache.js pdf-lib.min.js preview-scrollbar.js scrollbar-behavior.js; do cmp -s src/$f ../src/$f && echo "same $f" || echo "DIFF $f"; done
for f in $(ls src/fonts); do cmp -s src/fonts/$f ../src/fonts/$f && echo "same fonts/$f" || echo "DIFF fonts/$f"; done
python3 -m json.tool src/manifest.json > /tmp/rm.txt; python3 -m json.tool ../src/manifest.json > /tmp/lm.txt; diff /tmp/rm.txt /tmp/lm.txt
