# 📚 StudyPal (v1.0)

**Turn messy lecture PDFs, slides, and voice memos into exam-ready flashcards, practice quizzes, and clean study notes in seconds.**

StudyPal is a free, open-source, offline-first study companion built for college and high school students. No bloated paywalls, no ads, and complete ownership of your notes.

---

## ✨ Core Features (v1.0)
* **Instant AI Study Kits:** Drop any lecture PDF, slide deck, or voice recording to automatically generate a structured study guide, 15–25 grounded flashcards, and a 10-question practice quiz.
* **Smart Daily Review (FSRS):** Spaced-repetition scheduling that shows you flashcards right before you forget them.
* **Exam Cram Mode:** Switch on the countdown filter when a test is less than 72 hours away to drill your weak spots fast.
* **100% Offline-First:** Your notes and decks stay saved locally in your browser—study on campus Wi-Fi, on a bus, or offline without creating an account.
* **Course Hub Sharing:** Sign in with Google to publish your study decks by school and course code, or import decks shared by classmates.
* **Portable Backups:** Export your study materials anytime as clean study notes (`.md`), Anki decks (`.txt`), or shareable deck files (`.json`).

---

## 🧭 App Navigation & Button Guide

### Top Header Controls
* **`AI Ready ✨` (Status Badge):** Confirms that the AI generator is connected and ready to process lecture files. Clicking it opens the AI Settings panel.
* **`⚙️` (Settings Gear):** Opens optional settings where advanced users can enter a **Custom AI Key** (stored locally in their browser) or manage their campus profile.
* **`Sign In with Google`:** Optional one-click login that unlocks cloud backup, publishing decks to the Course Hub, upvoting, and posting in Q&A threads.
* **`?` (Help / Welcome Guide):** Reopens the 3-step quick-start guide for first-time visitors.

### Main Navigation Tabs
1. **`Study Kit` (Upload & Generate):**
   * **`Upload Lecture Notes or Audio`:** Drag and drop a PDF, paste lecture text, or record/upload audio to generate a complete study kit.
   * **`Generate Study Kit`:** Runs an academic integrity check and creates your summary notes, flashcards, and practice quiz.
2. **`Decks & Notes` (Your Personal Library):**
   * **`Smart Daily Review`:** Starts a spaced-repetition flashcard session (`Again`, `Hard`, `Good`, `Easy`) that schedules reviews right before you forget.
   * **`Exam Cram Mode`:** Bypasses normal review dates to rapidly drill your hardest cards before an upcoming exam (< 72 hours).
   * **`Practice Quiz`:** Launches a multiple-choice self-test with instant explanations and page/slide references.
   * **`Edit Notes`:** Opens a clean editor to customize or add to your AI-generated study guide.
   * **`Download Study Notes` / `Export to Anki` / `Save Deck File`:** Exports your deck to offline files you can keep forever or send on WhatsApp.
   * **`Open Saved Deck`:** Imports a shareable StudyPal deck file directly into your offline library.
3. **`Course Hub` (Classmate Deck Library):**
   * **`Search by School / Course Code`:** Filters public decks uploaded by students (e.g., `CSC 201`, `BIO 101`).
   * **`Publish to Course Hub`:** Shares one of your personal decks publicly so classmates can study from it.
   * **`Import / Fork Deck`:** Copies a classmate's public deck into your personal offline library so you can study or edit it.
   * **`Upvote`:** Boosts the best, most accurate study decks to the top of the course feed.
4. **`Q&A Bounties` (Peer Help Board):**
   * **`+ Post Question`:** Posts a tough class concept or practice question tagged with your school and course code.
   * **`Submit Answer`:** Submits an explanation (checked by the AI Answer Quality Check to filter out spam).
   * **`Accept Answer`:** Lets the question author mark the clearest, most helpful explanation as the verified solution.

---

## 🛠️ Tech Stack
* **Frontend:** React, TypeScript, Tailwind CSS (hosted on Cloudflare Pages)
* **AI Engine:** Google Gemini (`gemini-2.5-flash`) with strict JSON grounding
* **Offline Storage:** Browser IndexedDB + FSRS memory scheduler
* **Cloud Sync & Auth:** Firebase Authentication & Cloud Firestore

---

## 🚀 Getting Started Locally

1. **Clone the repository:**
   ```bash
   git clone https://github.com
   cd studypal
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Set up environment variables:**
   Create a `.env.local` file in the root directory:
   ```env
   VITE_FIREBASE_PROJECT_ID=studypalproject
   ```

4. **Run the development server:**
   ```bash
   npm run dev
   ```

---

## 🗺️ Roadmap
* **v1.0 (Current):** Local-first AI Study Kit generator, Smart Daily Review, Exam Cram Mode, and free Course Hub deck sharing.
* **v1.1 (Upcoming):** Peer Q&A boards with protected airtime, data, and gift card rewards powered by Paystack & Reloadly.

---

## 📄 License
StudyPal is free and open-source software licensed under the **GNU Affero General Public License v3.0 (AGPLv3)**. See the [LICENSE](./LICENSE) file for full details.
