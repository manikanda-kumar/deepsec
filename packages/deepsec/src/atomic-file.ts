import fs from "node:fs";
import path from "node:path";

function temporaryPath(file: string): string {
  return `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
}

export function atomicWriteFileSync(
  file: string,
  contents: string,
  options: { mode?: number } = {},
): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = temporaryPath(file);
  try {
    fs.writeFileSync(temp, contents, { encoding: "utf8", mode: options.mode });
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}
