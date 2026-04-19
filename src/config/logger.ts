/**
 * Simple file logger for Dave's Gaze.
 *
 * Log levels: DEBUG < INFO < WARN < ERROR
 * Controlled by LOG_LEVEL in .env (default: INFO).
 *
 * All output goes to data/davesgaze.log AND to stdout/stderr.
 * The log file is appended to (never truncated on startup).
 */

import fs from 'fs-extra';
import path from 'path';

const LOG_FILE = path.join(__dirname, '../../data/davesgaze.log');

type Level = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

const LEVELS: Record<Level, number> = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };

function activeLevel(): number {
    const env = (process.env.LOG_LEVEL || 'INFO').toUpperCase().trim() as Level;
    return LEVELS[env] ?? LEVELS.INFO;
}

function write(level: Level, msg: string): void {
    if (LEVELS[level] < activeLevel()) return;

    const ts   = new Date().toISOString();
    const line = `${ts} [${level}] ${msg}\n`;

    // Write to log file
    try {
        fs.ensureDirSync(path.dirname(LOG_FILE));
        fs.appendFileSync(LOG_FILE, line);
    } catch (_) {}

    // Also write to console
    if (level === 'ERROR' || level === 'WARN') {
        process.stderr.write(line);
    } else {
        process.stdout.write(line);
    }
}

export const logger = {
    debug: (msg: string) => write('DEBUG', msg),
    info:  (msg: string) => write('INFO',  msg),
    warn:  (msg: string) => write('WARN',  msg),
    error: (msg: string) => write('ERROR', msg),
    isDebug: () => activeLevel() <= LEVELS.DEBUG,
};
