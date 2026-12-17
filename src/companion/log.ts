/**
 * Companion logging: pino to a size-rotated file (companion.log, 5 MB × 3),
 * optionally teed to stderr. Tokens, cookies and authorization headers are
 * redacted, and callers never pass request bodies or secrets in the first place.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { pino, type Logger } from "pino";

export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_KEEP = 3;

export const REDACT_PATHS = [
	"token",
	"cookie",
	"authorization",
	"*.token",
	"*.cookie",
	"*.authorization",
	"headers.authorization",
	"headers.cookie",
	"req.headers.authorization",
	"req.headers.cookie"
];

/** A synchronous append stream that rotates `file` → `file.1` … `file.<keep>`. */
export class RotatingFileStream {
	private size: number;

	constructor(
		private readonly file: string,
		private readonly maxBytes = LOG_MAX_BYTES,
		private readonly keep = LOG_KEEP
	) {
		fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
		try {
			this.size = fs.statSync(file).size;
		} catch {
			this.size = 0;
		}
	}

	write(chunk: string): boolean {
		const bytes = Buffer.byteLength(chunk);
		if (this.size > 0 && this.size + bytes > this.maxBytes) this.rotate();
		try {
			fs.appendFileSync(this.file, chunk, { mode: 0o600 });
			this.size += bytes;
		} catch {
			// Logging must never take the companion down.
		}
		return true;
	}

	private rotate(): void {
		try {
			fs.rmSync(`${this.file}.${this.keep}`, { force: true });
			for (let i = this.keep - 1; i >= 1; i--) {
				if (fs.existsSync(`${this.file}.${i}`))
					fs.renameSync(`${this.file}.${i}`, `${this.file}.${i + 1}`);
			}
			fs.renameSync(this.file, `${this.file}.1`);
		} catch {
			// best effort
		}
		this.size = 0;
	}
}

export interface CompanionLoggerOptions {
	logFile?: string | null;
	stderr?: boolean;
	level?: string;
}

export function createCompanionLogger(options: CompanionLoggerOptions = {}): Logger {
	const streams: { stream: { write(msg: string): unknown } }[] = [];
	if (options.logFile) streams.push({ stream: new RotatingFileStream(options.logFile) });
	if (options.stderr) streams.push({ stream: process.stderr });
	const base = {
		level: options.level ?? process.env.LOG_LEVEL ?? "info",
		base: { pid: process.pid, name: "companion" },
		redact: { paths: REDACT_PATHS, censor: "[redacted]" }
	};
	if (streams.length === 0) return pino({ ...base, enabled: false });
	return pino(base, pino.multistream(streams));
}
