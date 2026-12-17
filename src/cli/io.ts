/** Where CLI commands print. stdout carries only command output (MCP stdio mode never uses it). */
export interface CliIO {
	out(line: string): void;
	err(line: string): void;
}

export const processIO: CliIO = {
	out: (line) => void process.stdout.write(`${line}\n`),
	err: (line) => void process.stderr.write(`${line}\n`)
};
