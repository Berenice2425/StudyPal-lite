# 🤝 Contributing to StudyPal

First off, thank you for considering contributing to **StudyPal**! Whether you're a student fixing a typo, improving flashcard UI, or building backend payout integrations for v1.1, your help makes studying easier and more accessible for students everywhere.

---

## 🌟 Ways to Contribute
You don't have to be a senior engineer to contribute:
* **Report Bugs:** Found a PDF or `.docx` that didn't parse properly, or a layout glitch on mobile? Open an Issue!
* **Suggest Features:** Have an idea that helps students retain faster or share notes better? Let us know.
* **UI & UX Improvements:** Help make buttons, dark/light themes, and mobile navigation even cleaner and friendlier for non-technical students.
* **Code Contributions:** Pick up an open issue (look for the `good first issue` label) and submit a Pull Request.

---

## 🛠️ Local Development Setup

1. **Fork the repository** on GitHub (`Berenice2425/StudyPal-lite`) and clone your fork:
   ```bash
   git clone https://github.com
   cd StudyPal-lite
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure environment variables:**
   Copy `.env.example` to `.env.local`:
   ```bash
   cp .env.example .env.local
   ```
   *(You can test AI Study Kit generation locally by entering your own free Gemini API key from [Google AI Studio](https://google.com) inside the app's **Settings (`⚙️`)** modal, or run completely offline using the built-in fallback engine.)*

4. **Start the development server:**
   ```bash
   npm run dev
   ```

---

## 📋 Pull Request Guidelines
To keep the codebase clean, fast, and safe for everyone:
1. **No Secret Keys:** Never commit `.env.local`, Gemini API keys, Paystack secret keys, or Reloadly credentials.
2. **Keep UI Student-Friendly:** Avoid technical jargon (like `JSON`, `FSRS`, `schema`, or `payload`) on user-facing buttons and labels—always use clear, everyday student language.
3. **Offline-First Compatibility:** Make sure core study features (flashcards, quizzes, note editing, exports) continue to work offline without requiring login.
4. **Test Your Build:** Run `npm run build` locally before opening a Pull Request to confirm there are no TypeScript or Vite build errors.

---

## 🐛 Reporting a Bug
When opening a GitHub Issue for a bug, please include:
* What device and browser you used (e.g., Android Chrome, Windows Edge, iPhone Safari).
* Steps to reproduce the issue.
* Screenshots or error messages if available.

---

## 📄 License
By contributing to StudyPal, you agree that your contributions will be licensed under the **GNU Affero General Public License v3.0 (AGPLv3)**, ensuring the project stays free and open for students forever.
