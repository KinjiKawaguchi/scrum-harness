import type { MemberSpec, Product } from '../members/config.ts'

/** The node's MCP server for one member: a program and its arguments, `--as` the member's own name. */
export type McpServer = { readonly command: string; readonly args: readonly string[] }

/** What a product needs to start a member: the settings with the defaults applied, and the first message. */
export type LaunchRequest = {
  readonly name: string
  readonly spec: MemberSpec
  /** The first message: the member's brief, or the note a moved member gets */
  readonly brief: string
  /** The id of the session to continue (a member that is moved to another account keeps its conversation) */
  readonly resume?: string
  /** The entry for the node's MCP server, under the name `agency`. Absent when the team has none configured */
  readonly mcp?: McpServer
  /** Tools the session is started without, in the product's own rule syntax (a ticket session is kept from the keys of the Workers) */
  readonly denied?: readonly string[]
  /** The paths the session's own file access is kept from, for a product whose rules do not name tools (Codex) */
  readonly kept?: KeptPaths
}

/** Absolute paths a session cannot touch at all (`hidden`) or can read and not change (`readOnly`). */
export type KeptPaths = { readonly hidden: readonly string[]; readonly readOnly: readonly string[] }

/** Builds the command line that starts a member of one product. Pure; it runs nothing. */
export type ProductLauncher = (request: LaunchRequest, scrum?: string) => readonly string[]
