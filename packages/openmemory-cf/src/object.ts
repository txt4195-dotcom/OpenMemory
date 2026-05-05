import { getConfig } from "./config";
import { CfDb } from "./db";
import { error, json, readJson, text } from "./http";
import { MemoryRuntime } from "./runtime";
import type { AddMemoryRequest, DurableObjectState, Env, QueryMemoryRequest } from "./types";

export class OpenMemoryObject {
  private readonly db: CfDb;
  private readonly runtime: MemoryRuntime;

  constructor(private readonly state: DurableObjectState, private readonly env: Env) {
    this.db = new CfDb(state.storage.sql);
    this.db.migrate();
    const objectKey = this.db.getSetting("object_key") || "anonymous";
    this.runtime = new MemoryRuntime(this.db, env, getConfig(env), objectKey);
  }

  async fetch(request: Request): Promise<Response> {
    const objectKey = request.headers.get("x-openmemory-object-key") || this.db.getSetting("object_key") || "anonymous";
    this.db.setSetting("object_key", objectKey);
    this.runtime.setObjectKey(objectKey);
    await this.ensureAlarm();

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();

    try {
      if (method === "GET" && path === "/health") return json({ ok: true, object: objectKey });

      if (method === "POST" && path === "/memory/add") {
        const body = await readJson<AddMemoryRequest>(request);
        const result = await this.runtime.addMemory(body);
        return json(result);
      }

      if (method === "POST" && path === "/memory/query") {
        const body = await readJson<QueryMemoryRequest>(request);
        const matches = await this.runtime.queryMemory(body);
        return json({ query: body.query, matches });
      }

      if (method === "POST" && path === "/memory/reinforce") {
        const body = await readJson<{ id?: string; boost?: number }>(request);
        if (!body.id) return error("id is required");
        await this.runtime.reinforceMemory(body.id, body.boost);
        return json({ ok: true });
      }

      const memoryMatch = path.match(/^\/memory\/([^/]+)$/);
      if (memoryMatch && method === "GET") {
        const memory = this.runtime.getMemory(decodeURIComponent(memoryMatch[1]));
        if (!memory) return error("memory not found", 404);
        return json(memory);
      }

      if (memoryMatch && method === "PATCH") {
        const body = await readJson<{ content?: string; tags?: string[]; metadata?: Record<string, unknown>; user_id?: string; project_id?: string }>(request);
        const result = await this.runtime.updateMemory(decodeURIComponent(memoryMatch[1]), body);
        return json(result);
      }

      if (memoryMatch && method === "DELETE") {
        const deleted = await this.runtime.deleteMemory(decodeURIComponent(memoryMatch[1]));
        return json({ ok: deleted });
      }

      if (method === "POST" && path === "/maintenance/decay") {
        const body = await readJson<{ limit?: number }>(request);
        return json(await this.runtime.runDecay(body.limit));
      }

      if (method === "POST" && path === "/maintenance/reflect") {
        const body = await readJson<{ user_id?: string }>(request);
        return json(await this.runtime.runReflection(body.user_id || objectKey));
      }

      if (method === "POST" && path === "/maintenance/summarize") {
        const body = await readJson<{ user_id?: string }>(request);
        if (body.user_id) return json(await this.runtime.updateUserSummary(body.user_id));
        return json(await this.runtime.updateAllUserSummaries());
      }

      if (method === "POST" && path === "/maintenance/run") {
        const body = await readJson<{ user_id?: string }>(request);
        return json(await this.runtime.runMaintenance(body.user_id || objectKey));
      }

      return text("not found", { status: 404 });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return error(message, 500);
    }
  }

  async alarm(): Promise<void> {
    const objectKey = this.db.getSetting("object_key") || "anonymous";
    this.runtime.setObjectKey(objectKey);
    await this.runtime.runMaintenance(objectKey);
    await this.ensureAlarm(true);
  }

  private async ensureAlarm(force = false): Promise<void> {
    if (!this.state.storage.setAlarm || !this.state.storage.getAlarm) return;
    const current = await this.state.storage.getAlarm();
    if (current && !force) return;
    const config = getConfig(this.env);
    const nextMinutes = Math.min(config.decayIntervalMinutes, config.reflectIntervalMinutes, config.userSummaryIntervalMinutes);
    await this.state.storage.setAlarm(Date.now() + Math.max(1, nextMinutes) * 60_000);
  }
}
