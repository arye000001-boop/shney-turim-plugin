# תוסף שני טורים לאוצריא

הצגת מסמך כספר מודפס עם אפשרות למספר טורים.

תוסף עבור תוכנת [אוצריא](https://github.com/Otzaria/otzaria).

> נוצר ע"י D9 חד צורבא וחד בדרא

> מוקדש לע"נ הבה"ח מאיר בן יבדלחט"א ר׳ אברהם הראל שאער זצ"ל

## התקנה

1. הורידו את קובץ ההתקנה העדכני מדף ה-[Releases](../../releases/latest) (קובץ בסיומת `.otzplugin`).
2. התקינו אותו באוצריא דרך מנגנון ההתקנה של תוספים.

דרישת מינימום: אוצריא בגרסה `0.9.98.1` ומעלה.

## שימוש

- כפתור **"פתח בתצוגת שני טורים"** בסרגל הכלים של הקורא.
- קיצור מקשים: `Ctrl` + `Shift` + `I`.
- לשונית כלים בשם **"שני טורים"**.

## מבנה המאגר

| נתיב | תיאור |
|------|--------|
| `src/` | קוד המקור של התוסף (`manifest.json`, `index.html`, קובצי העזר, תיקיית `fonts` והספריות `pdf-lib`, `fontkit` ו-`jszip`) |
| `dist/` | תיקיית הפלט של `build.sh` (לא נשמרת במאגר) |
| `.github/workflows/` | בנייה אוטומטית של התוסף |
| `build.sh` | סקריפט שאורז את `src/` לקובץ `.otzplugin` חדש |

## בנייה מחדש

```bash
./build.sh
```

הסקריפט קורא את הגרסה מ-`src/manifest.json` ויוצר את `dist/shney-turim-v<גרסה>.otzplugin`.

## בנייה אוטומטית

בכל push ל-`main` שמשנה את `src/`, GitHub Actions בונה את קובץ ה-`.otzplugin` ומעלה אותו ל-Release של הגרסה הנוכחית (לפי `version` ב-`src/manifest.json`).
כדי להוציא גרסה חדשה, מעדכנים את `version` ב-`src/manifest.json` ועושים push, והשאר קורה לבד.

## ספריות צד שלישי

- [pdf-lib](https://github.com/Hopding/pdf-lib)
- [fontkit](https://github.com/foliojs/fontkit)

## בדיקות וכלים

- `tests/run.js` – בדיקות אוטומטיות ללא תלות באוצריא (תחביר, הפניות לקבצים, ניקוי HTML כולל מרוץ ומקרי קצה). הרצה: `npm install --no-save acorn && node tests/run.js`.
- `tests/check_icon_fonts.py` – בודק שכל קוד אייקון מ-`src/icons.js` קיים בגופני החבילה. הרצה: `pip install fonttools && python3 tests/check_icon_fonts.py`.
- `tools/subset_icon_fonts.py` – יוצר את גופני האייקונים הקטנים שב-`src/fonts` מהגופנים המלאים ב-`tools/full-fonts`. אחרי הוספת אייקון חדש ל-`src/icons.js` יש להריץ אותו ואז את הבדיקה שלמעלה.
- הבדיקות רצות אוטומטית לפני כל בנייה ופרסום (`.github/workflows`).
