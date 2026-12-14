import { randomBytes, scryptSync } from "node:crypto";
import { Writable } from "node:stream";
import { createInterface } from "node:readline/promises";

if (!process.stdin.isTTY) throw new Error("Run this command in an interactive terminal.");

const hiddenOutput = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
const prompt = createInterface({ input: process.stdin, output: hiddenOutput, terminal: true });
try {
  process.stdout.write("Preview owner password (input hidden): ");
  const password = await prompt.question("");
  process.stdout.write("\nConfirm password (input hidden): ");
  const confirmation = await prompt.question("");
  process.stdout.write("\n");
  if (password.length < 16 || password !== confirmation) throw new Error("Password must contain at least 16 characters and match confirmation.");
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  process.stdout.write(`PREVIEW_OWNER_PASSWORD_SCRYPT=scrypt$${salt.toString("hex")}$${hash.toString("hex")}\n`);
} finally {
  prompt.close();
}
