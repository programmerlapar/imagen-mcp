import os from 'node:os';

export function expandHome(value: string, home: string = os.homedir()): string {
  if (value === '~') {
    return home;
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return `${home}${value.slice(1)}`;
  }
  return value;
}
