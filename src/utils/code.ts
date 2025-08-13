import { customAlphabet } from 'nanoid';

// Human-friendly: avoid ambiguous chars
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const nano = customAlphabet(alphabet, 7); // 6–8 requested; choose 7 by default

export function generateSessionCode(): string {
  return nano();
}


