/** Sandboxed code execution tool definition for the assistant. */
import { ToolError, type ToolDefinition } from './tool-contract'
import { runSandboxedCode } from './code-sandbox'
import { tool } from './tool-kit'
export const CODE_TOOLS: ToolDefinition[] = [
  tool({
    name: 'code_execute',
    permission: 'write',
    // Enough for the loop this tool exists for — run, read the error, fix the line, run again — and no
    // more. Past that the model is searching rather than computing, and the reader is paying per request.
    maxCallsPerTurn: 3,
    description: 'Run a short JavaScript program and read back what it printed and returned. Write the body of an async function: `return` the value you want back, and `console.log` anything you want to see along the way. It is a small interpreter with no network, no imports, no timers and no access to the reader\'s notes or files, so it is a scratchpad for calculation and text handling rather than a way to reach anything. Use it when a number or a transformation has to be right.',
    fields: {
      code: {
        type: 'string',
        minLength: 1,
        maxLength: 20_000,
        description: 'The program itself. `return` and `await` both work, and `console.log` comes back to you. If the result carries an `error`, fix that line and run again.',
      },
    },
    async run(args) {
      try {
        return await runSandboxedCode(String(args.code))
      } catch (error) {
        throw new ToolError(error instanceof Error ? error.message : 'The code interpreter failed.')
      }
    },
  }),
]
