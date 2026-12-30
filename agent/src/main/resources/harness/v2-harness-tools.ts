import { Plugin } from "@opencode/plugin"

const workspaceUrl = process.env.VIBECODE_WORKSPACE_BRIDGE_URL
const workspaceToken = process.env.VIBECODE_WORKSPACE_BRIDGE_TOKEN
const sandboxUrl = process.env.VIBECODE_SANDBOX_BRIDGE_URL
const sandboxToken = process.env.VIBECODE_SANDBOX_BRIDGE_TOKEN
const readOnly = process.env.VIBECODE_HARNESS_READ_ONLY === "1"

async function workspaceCall(path: string, body: unknown): Promise<string> {
  if (!workspaceUrl || !workspaceToken) {
    throw new Error("workspace guard is not configured")
  }
  const response = await fetch(workspaceUrl + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-workspace-token": workspaceToken,
    },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(path + " rejected: " + text)
  }
  return text
}

function objectSchema(properties: Record<string, unknown>, required: string[]) {
  return { type: "object", properties, required, additionalProperties: false }
}

export default Plugin.define({
  id: "vibecode.harness",
  async setup(ctx) {
    const workspaceDir = ctx.location.directory
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "sandbox_read",
        description: "Read a text file inside the repository. The built-in read tool is disabled. "
          + "Paths are resolved inside the workspace; symlinks that escape it and credential paths are rejected.",
        input: objectSchema({
          filePath: { type: "string" },
          offset: { type: "number" },
          limit: { type: "number" },
        }, ["filePath"]),
        execute: async (input: any) => ({
          content: await workspaceCall("/read", {
            path: input.filePath,
            offset: input.offset,
            limit: input.limit,
          }),
        }),
      })
      editor.add({
        name: "sandbox_grep",
        description: "Search file contents inside the repository. The built-in grep tool is disabled. "
          + "Paths and symlinks are resolved inside the workspace; credential paths are rejected.",
        input: objectSchema({
          pattern: { type: "string" },
          path: { type: "string" },
          include: { type: "string" },
        }, ["pattern"]),
        execute: async (input: any) => ({
          content: await workspaceCall("/grep", {
            pattern: input.pattern,
            path: input.path,
            include: input.include,
          }),
        }),
      })
      if (!readOnly) {
        editor.add({
          name: "sandbox_write",
          description: "Write a text file inside the repository. The built-in write/edit tools are disabled. "
            + "The parent directory must already exist; symlink writes and credential/VCS/control paths are rejected. "
            + "Writes UTF-8 exactly; use sandbox_edit for BOM/CRLF-preserving changes.",
          input: objectSchema({
            filePath: { type: "string" },
            content: { type: "string" },
          }, ["filePath", "content"]),
          execute: async (input: any) => ({
            content: await workspaceCall("/write", {
              path: input.filePath,
              content: input.content,
            }),
          }),
        })
        editor.add({
          name: "sandbox_edit",
          description: "Replace text in a file inside the repository. The built-in edit/write tools are disabled. "
            + "oldString must be unique unless replaceAll is true; paths are guarded like sandbox_write. "
            + "Preserves BOM/CRLF; the resulting file must be at most 1 MiB.",
          input: objectSchema({
            filePath: { type: "string" },
            oldString: { type: "string" },
            newString: { type: "string" },
            replaceAll: { type: "boolean" },
          }, ["filePath", "oldString", "newString"]),
          execute: async (input: any) => ({
            content: await workspaceCall("/edit", {
              path: input.filePath,
              oldString: input.oldString,
              newString: input.newString,
              replaceAll: input.replaceAll,
            }),
          }),
        })
      }
    })

    if (sandboxUrl && sandboxToken) {
      await ctx.tool.transform((editor) => {
        editor.add({
          name: "sandbox_bash",
          description: "Run a shell command in the isolated ticket sandbox. "
            + "Use this instead of the disabled built-in shell tool. "
            + "The workspace is mounted at /workspace; prefer relative paths.",
          input: objectSchema({
            command: { type: "string" },
            timeout: { type: "number" },
            description: { type: "string" },
          }, ["command"]),
          execute: async (input: any) => {
            const requestId = (globalThis.crypto
              && typeof globalThis.crypto.randomUUID === "function")
              ? globalThis.crypto.randomUUID()
              : "req-" + Date.now() + "-" + Math.random().toString(16).slice(2)
            const response = await fetch(sandboxUrl + "/exec", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-sandbox-token": sandboxToken,
              },
              body: JSON.stringify({
                requestId,
                command: input.command,
                cwd: workspaceDir,
                timeoutSeconds: input.timeout,
                stream: true,
              }),
            })
            if (!response.ok) {
              const text = await response.text()
              throw new Error("sandbox command rejected: " + text)
            }
            if (!response.body) {
              const body = JSON.parse(await response.text())
              if (body.timedOut) {
                throw new Error("sandbox command timed out\n" + (body.output || ""))
              }
              const output = body.output || ""
              return {
                content: body.exitCode === 0
                  ? output
                  : output + "\n\n(exit code " + body.exitCode + ")",
              }
            }
            const reader = response.body.getReader()
            const decoder = new TextDecoder()
            let buffer = ""
            let final: any = null
            while (true) {
              const piece = await reader.read()
              buffer += decoder.decode(piece.value || new Uint8Array(), { stream: !piece.done })
              let index = buffer.indexOf("\n")
              while (index >= 0) {
                const line = buffer.slice(0, index).trim()
                buffer = buffer.slice(index + 1)
                if (line) {
                  const event = JSON.parse(line)
                  if (event.type === "result") {
                    final = event
                  } else if (event.type === "error") {
                    throw new Error(event.error || "sandbox command failed")
                  }
                }
                index = buffer.indexOf("\n")
              }
              if (piece.done) break
            }
            if (!final) {
              throw new Error("sandbox bridge stream ended without a result")
            }
            if (final.timedOut) {
              throw new Error("sandbox command timed out\n" + (final.output || ""))
            }
            const output = final.output || ""
            return {
              content: final.exitCode === 0
                ? output
                : output + "\n\n(exit code " + final.exitCode + ")",
            }
          },
        })
      })
    }
  },
})
