# YuLiang Translations (i18n)

Built-in languages:
- `zh-CN` — 简体中文 (default)
- `en` — English

## Option 1: Load a Custom Language Pack at Runtime (No Build Needed)

1. Open **Settings → Language → Export Template** to save `yuliang-locale-template.json`.
2. Edit `code`, `name`, `nativeName`, `author`, and translate the entries inside `messages`:

```json
{
  "code": "ja",
  "name": "Japanese",
  "nativeName": "日本語",
  "author": "your-github-handle",
  "version": "1.0.0",
  "messages": {
    "app.name": "YuLiang",
    "nav.overview": "クォータ",
    "nav.pet": "ペット",
    "nav.events": "通知",
    "nav.settings": "設定"
  }
}
```

3. Click **Import Pack (.json)** in **Settings → Language**. Any missing keys automatically fall back to English / Simplified Chinese.

## Option 2: Contribute a Built-in Language via Pull Request

1. Copy `src/i18n/locales/en.json` to `src/i18n/locales/<lang>.json`.
2. Register it in `BUILTIN_DICTS` in `src/i18n/index.tsx`.
3. Open a pull request.
