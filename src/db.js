import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from './auth.js';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('Student','Instructor','Admin')),
  created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS courses (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  category   TEXT NOT NULL,
  instructor TEXT NOT NULL,
  icon       TEXT NOT NULL DEFAULT '</>',
  gradient   TEXT NOT NULL DEFAULT '#7c3aed,#4c1d95',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS enrollments (
  user_id   INTEGER NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  progress  INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  PRIMARY KEY (user_id, course_id)
);
CREATE TABLE IF NOT EXISTS tasks (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  title    TEXT NOT NULL,
  category TEXT NOT NULL,
  detail   TEXT NOT NULL,
  type     TEXT NOT NULL CHECK (type IN ('Quiz','Assignment')),
  due      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS submissions (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id      INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, task_id)
);
CREATE TABLE IF NOT EXISTS books (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mentors (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  name  TEXT NOT NULL,
  title TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS follows (
  user_id   INTEGER NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  mentor_id INTEGER NOT NULL REFERENCES mentors(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, mentor_id)
);
`;

export function openDb(dbPath = ':memory:', { seedDemo = true } = {}) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  seed(db, seedDemo);
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function seed(db, seedDemo) {
  const has = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n > 0;

  if (!has('courses')) {
    const ins = db.prepare('INSERT INTO courses (title, category, instructor, icon, gradient) VALUES (?,?,?,?,?)');
    [
      ["Beginner's Guide to Becoming a Frontend Developer", 'Frontend', 'Prashant Kumar Singh', '</>', '#7c3aed,#4c1d95'],
      ['PHP & MySQL for Web Applications', 'Backend', 'Dr. Kruthika S G', 'PHP', '#6366f1,#312e81'],
      ['Database Design with MySQL', 'Database', 'Ravi Kumar', 'DB', '#0ea5e9,#075985'],
      ['HTML, CSS & JavaScript Essentials', 'Frontend', 'Ravi Kumar', 'JS', '#f59e0b,#b45309'],
      ['Introduction to Machine Learning', 'AI/ML', 'Anita Rao', 'ML', '#10b981,#065f46'],
      ['Programming in C', 'Backend', 'Anita Rao', 'C', '#ec4899,#831843'],
    ].forEach((c) => ins.run(...c));
  }
  if (!has('tasks')) {
    const ins = db.prepare('INSERT INTO tasks (title, category, detail, type, due) VALUES (?,?,?,?,?)');
    ins.run('HTML Forms Quiz', 'Frontend', '10 questions', 'Quiz', '2026-11-28');
    ins.run('PHP Login Assignment', 'Backend', 'Upload .zip', 'Assignment', '2026-12-02');
    ins.run('SQL Joins Quiz', 'Database', '15 questions', 'Quiz', '2026-12-05');
  }
  if (!has('books')) {
    const ins = db.prepare('INSERT INTO books (title) VALUES (?)');
    ['Web Technologies – Black Book', 'Database System Concepts', 'Programming in ANSI C',
     'Pattern Recognition and Machine Learning'].forEach((b) => ins.run(b));
  }
  if (!has('mentors')) {
    const ins = db.prepare('INSERT INTO mentors (name, title) VALUES (?,?)');
    [['Prashant Kumar Singh', 'Software Developer'], ['Ravi Kumar', 'Database Engineer'],
     ['Dr. Kruthika S G', 'Assistant Professor'], ['Anita Rao', 'ML Engineer']].forEach((m) => ins.run(...m));
  }
  if (seedDemo && !has('users')) {
    const ins = db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?,?,?,?)');
    const student = ins.run('Demo Student', 'student@ecms.test', hashPassword('student123'), 'Student');
    ins.run('Demo Instructor', 'instructor@ecms.test', hashPassword('instructor123'), 'Instructor');
    ins.run('Demo Admin', 'admin@ecms.test', hashPassword('admin123'), 'Admin');
    // Same starting state as the original static page
    const enr = db.prepare('INSERT INTO enrollments (user_id, course_id, progress) VALUES (?,?,?)');
    [[1, 50], [2, 25], [4, 80], [6, 100]].forEach(([cid, p]) => enr.run(Number(student.lastInsertRowid), cid, p));
  }
}
