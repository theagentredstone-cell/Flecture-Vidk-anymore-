// Tools Fletcher can use during a conversation. Google Search runs on
// Google's side; the satchel tools run here on the phone.

import { addNote, forgetMatching, loadNotes } from './satchel.js';

const SATCHEL_TOOLS = [
  {
    name: 'remember',
    description:
      'Put a note in your satchel so you remember it in future conversations. Use it when they ask you to remember something, or share a lasting fact that will help later (their name, likes, important dates, ongoing projects). One short fact per note, written so it makes sense on its own later.',
    parameters: {
      type: 'OBJECT',
      properties: {
        note: {
          type: 'STRING',
          description: 'The fact, for example "Their name is Sam." or "Science project is due Friday, December 18, 2026."',
        },
      },
      required: ['note'],
    },
  },
  {
    name: 'forget',
    description: 'Take notes out of your satchel when they ask you to forget something or a note is out of date.',
    parameters: {
      type: 'OBJECT',
      properties: {
        about: { type: 'STRING', description: 'Words from the note or notes to remove.' },
      },
      required: ['about'],
    },
  },
];

// The `tools` list for the voice brain's setup.
export function buildTools({ search }) {
  const tools = [{ functionDeclarations: SATCHEL_TOOLS }];
  if (search) tools.push({ googleSearch: {} });
  return tools;
}

// Runs one tool call. Returns { response } to send back to the brain, and
// optionally { notice } to show on screen.
export function runTool(name, args = {}) {
  if (name === 'remember') {
    const { note, added } = addNote(args.note);
    if (!note) return { response: { error: 'The note was empty.' } };
    return {
      response: { result: added ? 'saved' : 'already in the satchel' },
      notice: added ? `Saved to satchel: ${note.text}` : null,
    };
  }
  if (name === 'forget') {
    const removed = forgetMatching(args.about);
    if (!removed.length) {
      return {
        response: {
          result: 'nothing matched',
          notes_in_satchel: loadNotes().map((n) => n.text),
        },
      };
    }
    return {
      response: { result: 'removed', removed: removed.map((n) => n.text) },
      notice: `Took out of satchel: ${removed.map((n) => n.text).join(' / ')}`,
    };
  }
  return { response: { error: `There's no tool called ${name}.` } };
}
