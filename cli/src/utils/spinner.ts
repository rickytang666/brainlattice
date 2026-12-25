import ora, { type Options, type Ora } from 'ora';

// ora's default swallows ctrl+c: it puts the terminal in raw mode, and outside the shell nothing reads the key
export const createSpinner = (options: Options): Ora => ora({ ...options, discardStdin: false });
