# 📚 StudyPal-Lite (v1.0) — Privacy-First AI Study Companion & Spaced Repetition

**Turn messy lecture PDFs, slides, and voice memos into exam-ready flashcards, practice quizzes, and clean study notes in seconds.**


**Live App:** [https://studypal-lite.pages.dev](https://studypal-lite.pages.dev)    
**License:** GNU Affero General Public License v3.0 (AGPLv3)

**StudyPal** is an open-source, offline-first study web app built to help students turn messy lecture materials into structured study notes, active-recall flashcards, and practice quizzes in seconds—without burning mobile data or locking core features behind paywalls.

---

## ✨ Key Features (v1.0)

* **📄 Upload / Snap Notes (PDF, Word `.docx` & Handwritten Camera Snap):**
  * Drop a `.pdf` handout, `.docx` lecture note, or snap a photo of handwritten notes/whiteboards directly on your phone.
  * Processes files privately on your device, with built-in OCR fallback and optional Gemini AI enhancement.
* **🎙️ Live Voice-to-Notes Transcription:**
  * Record live explanations during lectures or study groups and watch your spoken words transcribe straight into study notes.
* **🧮 Balanced Study Kit & Math/Science Formulas Mode:**
  * Switch between general conceptual decks and **Math & Science Formulas** mode with crisp LaTeX (`KaTeX`) equation rendering across study guides, flashcards, and quizzes.
* **⚡ Spaced Repetition & Exam Cram Mode (`<72h`):**
  * Smart daily review scheduling plus a high-speed **Exam Cram Mode** that drills weak cards fast right before a test.
* **🌐 Shared Course Hub & Peer Q&A:**
  * Sign in with Google to publish decks for your courses, download verified decks from classmates, and ask or answer study questions.
* **📴 100% Offline-Ready:**
  * All generated study kits, flashcards, and review progress save locally in your browser so you can study anywhere—even with zero network.

---

## 🛠️ Tech Stack

* **Frontend:** React, TypeScript, Vite, Tailwind CSS, `KaTeX`
* **On-Device Document & OCR Processing:** `pdfjs-dist`, `mammoth` (`.docx`), `tesseract.js` (offline OCR), Web Speech API
* **AI Enhancement (Optional BYOK):** Google Gemini API (`gemini-2.5-flash`)
* **Backend & Hosting:** Firebase Authentication, Cloud Firestore, Cloudflare Pages

---
## 🧑‍💻 Run It Locally

```bash
npm ci            # install exactly what the lockfile pins
npm run dev       # start the app
npm run lint      # type-check
npm test          # unit tests (offline study engine)
npm run build     # production build
```

Every pull request runs the same checks in GitHub Actions (`.github/workflows/ci.yml`).

## 🤝 Contributing

Contributions from students, designers, and developers are warmly welcomed! Check out [CONTRIBUTING.md](./CONTRIBUTING.md) for setup instructions and pull request guidelines.
