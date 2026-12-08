---
layout: post
title: "How to Disable IntelliSense and Autocomplete Popups in VS Code"
description: "A quick settings.json snippet to stop automatic IntelliSense popups, trigger-character suggestions, and inline ghost-text completions in VS Code—great for coding interview prep or distraction-free coding."
date: 2026-12-07 22:07:00 -0800
categories: [productivity, vscode]
tags: [vscode, intellisense, autocomplete, productivity, interview-prep]
---

# How to Disable IntelliSense and Autocomplete Popups in VS Code

Whether you are practicing for coding interviews without autocomplete crutches, learning a new language's standard library by memory, or just tired of suggestion popups flashing on every keystroke, you can turn off automatic IntelliSense in VS Code with a few lines in `settings.json`.

---

## Quick Solution (`settings.json`)

1. Open the Command Palette in VS Code:
   - **Linux / Windows:** `Ctrl + Shift + P`
   - **macOS:** `Cmd + Shift + P`
2. Run **`Preferences: Open User Settings (JSON)`** *(or **`Preferences: Open Workspace Settings (JSON)`** if you only want this disabled in one project folder)*.
3. Add the following settings:

```json
{
    "editor.quickSuggestions": {
        "other": "off",
        "comments": "off",
        "strings": "off"
    },
    "editor.suggestOnTriggerCharacters": false,
    "editor.inlineSuggest.enabled": false
}
```

Save the file—the changes take effect immediately without restarting VS Code.

---

## What Each Setting Controls

| Setting | Value | What It Disables |
| :--- | :--- | :--- |
| `editor.quickSuggestions` (`other`, `comments`, `strings`) | `"off"` | Stops the autocomplete dropdown from popping up automatically as you type code, comments, or string literals. |
| `editor.suggestOnTriggerCharacters` | `false` | Stops IntelliSense from opening automatically when you type trigger characters like `.`, `::`, `->`, or `/`. |
| `editor.inlineSuggest.enabled` | `false` | Turns off inline gray "ghost text" completions (such as AI/Copilot inline suggestions). |

---

## Still Want Suggestions On Demand?

Turning off automatic popups does **not** remove IntelliSense completely. Whenever you genuinely want a completion list, just press:

- **`Ctrl + Space`** (works on Linux, Windows, and macOS)

---

## Bonus: Optional Extras

### 1. Disable It Only for One Workspace (Great for Interview Prep)
Instead of editing your global User Settings, put the snippet into `.vscode/settings.json` inside your practice repo. That way your interview-prep folder stays autocomplete-free while your regular projects keep full IntelliSense.

### 2. Disable It Only for a Specific Language
Wrap the settings in a language block (for example, Python or C#):

```json
{
    "[python]": {
        "editor.quickSuggestions": {
            "other": "off",
            "comments": "off",
            "strings": "off"
        },
        "editor.suggestOnTriggerCharacters": false,
        "editor.inlineSuggest.enabled": false
    }
}
```

### 3. Silence Parameter Hints and Hover Tooltips Too
If you want an even quieter editor, you can also add:

```json
{
    "editor.parameterHints.enabled": false,
    "editor.hover.enabled": false
}
```
