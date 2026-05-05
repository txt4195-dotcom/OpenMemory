import type { MemoryRow, Sector, SqlStorage, UserRow, VectorCacheRow } from "./types";

const asRows = <T>(cursor: Iterable<Record<string, unknown>>): T[] => Array.from(cursor) as T[];

export class CfDb {
  private migrated = false;

  constructor(private readonly sql: SqlStorage) {}

  migrate(): void {
    if (this.migrated) return;
    const statements = [
      `create table if not exists settings(key text primary key,value text)`,
      `create table if not exists memories(
        id text primary key,
        user_id text not null,
        project_id text,
        segment integer default 0,
        content text not null,
        simhash text,
        primary_sector text not null,
        tags text,
        meta text,
        created_at integer,
        updated_at integer,
        last_seen_at integer,
        salience real,
        decay_lambda real,
        version integer default 1,
        mean_dim integer,
        mean_vec text,
        feedback_score real default 0,
        summary text
      )`,
      `create table if not exists vectors(
        vector_id text primary key,
        id text not null,
        sector text not null,
        user_id text not null,
        project_id text,
        dim integer not null,
        tier text not null default 'hot',
        v text not null,
        created_at integer,
        updated_at integer
      )`,
      `create table if not exists waypoints(
        src_id text not null,
        dst_id text not null,
        user_id text not null,
        project_id text,
        weight real not null,
        created_at integer,
        updated_at integer,
        primary key(src_id,dst_id,user_id)
      )`,
      `create table if not exists embed_logs(id text primary key,model text,status text,ts integer,err text)`,
      `create table if not exists users(user_id text primary key,summary text,reflection_count integer default 0,created_at integer,updated_at integer)`,
      `create table if not exists stats(id integer primary key autoincrement,type text not null,count integer default 1,ts integer not null)`,
      `create table if not exists temporal_facts(
        id text primary key,
        user_id text,
        project_id text,
        subject text not null,
        predicate text not null,
        object text not null,
        valid_from integer not null,
        valid_to integer,
        confidence real not null,
        last_updated integer not null,
        metadata text
      )`,
      `create table if not exists temporal_edges(
        id text primary key,
        source_id text not null,
        target_id text not null,
        relation_type text not null,
        valid_from integer not null,
        valid_to integer,
        weight real not null,
        metadata text
      )`,
      `create index if not exists idx_memories_user on memories(user_id)`,
      `create index if not exists idx_memories_project on memories(project_id)`,
      `create index if not exists idx_memories_sector on memories(primary_sector)`,
      `create index if not exists idx_memories_segment on memories(segment)`,
      `create index if not exists idx_memories_simhash on memories(simhash)`,
      `create index if not exists idx_vectors_id on vectors(id)`,
      `create index if not exists idx_vectors_sector on vectors(sector)`,
      `create index if not exists idx_vectors_user on vectors(user_id)`,
      `create index if not exists idx_waypoints_src on waypoints(src_id)`,
      `create index if not exists idx_waypoints_dst on waypoints(dst_id)`,
      `create index if not exists idx_stats_ts on stats(ts)`
    ];
    for (const statement of statements) this.sql.exec(statement);
    this.migrated = true;
  }

  run(query: string, params: unknown[] = []): void {
    this.sql.exec(query, ...params);
  }

  all<T = Record<string, unknown>>(query: string, params: unknown[] = []): T[] {
    return asRows<T>(this.sql.exec(query, ...params));
  }

  get<T = Record<string, unknown>>(query: string, params: unknown[] = []): T | undefined {
    return this.all<T>(query, params)[0];
  }

  getSetting(key: string): string | null {
    return this.get<{ value: string }>("select value from settings where key=?", [key])?.value || null;
  }

  setSetting(key: string, value: string): void {
    this.run("insert into settings(key,value) values(?,?) on conflict(key) do update set value=excluded.value", [key, value]);
  }

  insertMemory(memory: MemoryRow): void {
    this.run(
      `insert into memories(
        id,user_id,project_id,segment,content,simhash,primary_sector,tags,meta,created_at,updated_at,last_seen_at,
        salience,decay_lambda,version,mean_dim,mean_vec,feedback_score,summary
      ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        memory.id,
        memory.user_id,
        memory.project_id,
        memory.segment,
        memory.content,
        memory.simhash,
        memory.primary_sector,
        memory.tags,
        memory.meta,
        memory.created_at,
        memory.updated_at,
        memory.last_seen_at,
        memory.salience,
        memory.decay_lambda,
        memory.version,
        memory.mean_dim,
        memory.mean_vec,
        memory.feedback_score,
        memory.summary
      ]
    );
  }

  updateMemoryCore(id: string, content: string, primarySector: Sector, tags: string | null, meta: string | null, updatedAt: number): void {
    this.run(
      `update memories set content=?,primary_sector=?,tags=?,meta=?,updated_at=?,version=version+1 where id=?`,
      [content, primarySector, tags, meta, updatedAt, id]
    );
  }

  updateMemoryMeta(id: string, content: string, tags: string | null, meta: string | null, updatedAt: number): void {
    this.run(`update memories set content=?,tags=?,meta=?,updated_at=?,version=version+1 where id=?`, [content, tags, meta, updatedAt, id]);
  }

  updateMeanVector(id: string, vector: number[]): void {
    this.run("update memories set mean_dim=?,mean_vec=?,updated_at=? where id=?", [vector.length, JSON.stringify(vector), Date.now(), id]);
  }

  updateSummary(id: string, summary: string): void {
    this.run("update memories set summary=?,updated_at=? where id=?", [summary, Date.now(), id]);
  }

  updateSeen(id: string, lastSeenAt: number, salience: number, updatedAt: number): void {
    this.run("update memories set last_seen_at=?,salience=?,updated_at=? where id=?", [lastSeenAt, salience, updatedAt, id]);
  }

  updateFeedback(id: string, feedbackScore: number): void {
    this.run("update memories set feedback_score=?,updated_at=? where id=?", [feedbackScore, Date.now(), id]);
  }

  deleteMemory(id: string): void {
    this.run("delete from memories where id=?", [id]);
  }

  getMemory(id: string): MemoryRow | undefined {
    return this.get<MemoryRow>("select * from memories where id=?", [id]);
  }

  getMemoryBySimhash(simhash: string): MemoryRow | undefined {
    return this.get<MemoryRow>("select * from memories where simhash=? order by salience desc limit 1", [simhash]);
  }

  allMemories(limit = 100, offset = 0): MemoryRow[] {
    return this.all<MemoryRow>("select * from memories order by created_at desc limit ? offset ?", [limit, offset]);
  }

  memoriesByUser(userId: string, limit = 100, offset = 0): MemoryRow[] {
    return this.all<MemoryRow>("select * from memories where user_id=? order by created_at desc limit ? offset ?", [userId, limit, offset]);
  }

  memoriesBySector(sector: Sector, limit = 100, offset = 0): MemoryRow[] {
    return this.all<MemoryRow>("select * from memories where primary_sector=? order by created_at desc limit ? offset ?", [sector, limit, offset]);
  }

  countSegment(segment: number): number {
    return this.get<{ c: number }>("select count(*) as c from memories where segment=?", [segment])?.c || 0;
  }

  maxSegment(): number {
    return this.get<{ max_seg: number }>("select coalesce(max(segment), 0) as max_seg from memories")?.max_seg || 0;
  }

  segments(): number[] {
    return this.all<{ segment: number }>("select distinct segment from memories order by segment desc").map((row) => row.segment);
  }

  upsertVector(row: VectorCacheRow): void {
    this.run(
      `insert into vectors(vector_id,id,sector,user_id,project_id,dim,tier,v,created_at,updated_at)
       values(?,?,?,?,?,?,?,?,?,?)
       on conflict(vector_id) do update set id=excluded.id,sector=excluded.sector,user_id=excluded.user_id,project_id=excluded.project_id,dim=excluded.dim,tier=excluded.tier,v=excluded.v,updated_at=excluded.updated_at`,
      [row.vector_id, row.id, row.sector, row.user_id, row.project_id, row.dim, row.tier, row.v, row.created_at, row.updated_at]
    );
  }

  getVector(id: string, sector: Sector): VectorCacheRow | undefined {
    return this.get<VectorCacheRow>("select * from vectors where id=? and sector=?", [id, sector]);
  }

  getVectorsById(id: string): VectorCacheRow[] {
    return this.all<VectorCacheRow>("select * from vectors where id=?", [id]);
  }

  getVectorsBySector(sector: Sector, userId?: string, projectId?: string | null, dim?: number): VectorCacheRow[] {
    const params: unknown[] = [sector];
    let where = "sector=?";
    if (userId) {
      where += " and user_id=?";
      params.push(userId);
    }
    if (projectId) {
      where += " and (project_id=? or project_id='system_global' or project_id is null)";
      params.push(projectId);
    }
    if (dim) {
      where += " and dim=?";
      params.push(dim);
    }
    return this.all<VectorCacheRow>(`select * from vectors where ${where}`, params);
  }

  deleteVector(id: string, sector: Sector): void {
    this.run("delete from vectors where id=? and sector=?", [id, sector]);
  }

  deleteVectors(id: string): void {
    this.run("delete from vectors where id=?", [id]);
  }

  upsertWaypoint(srcId: string, dstId: string, userId: string, projectId: string | null, weight: number, now: number): void {
    this.run(
      `insert into waypoints(src_id,dst_id,user_id,project_id,weight,created_at,updated_at)
       values(?,?,?,?,?,?,?)
       on conflict(src_id,dst_id,user_id) do update set project_id=excluded.project_id,weight=excluded.weight,updated_at=excluded.updated_at`,
      [srcId, dstId, userId, projectId, weight, now, now]
    );
  }

  getWaypoint(srcId: string, dstId: string, userId: string): { weight: number; created_at: number } | undefined {
    return this.get<{ weight: number; created_at: number }>("select weight,created_at from waypoints where src_id=? and dst_id=? and user_id=?", [
      srcId,
      dstId,
      userId
    ]);
  }

  neighbors(srcId: string, userId: string): Array<{ dst_id: string; weight: number }> {
    return this.all<{ dst_id: string; weight: number }>("select dst_id,weight from waypoints where src_id=? and user_id=? order by weight desc", [
      srcId,
      userId
    ]);
  }

  deleteWaypoints(id: string): void {
    this.run("delete from waypoints where src_id=? or dst_id=?", [id, id]);
  }

  pruneWaypoints(threshold: number): number {
    this.run("delete from waypoints where weight<?", [threshold]);
    return 0;
  }

  logMaintenance(type: "decay" | "reflect" | "consolidate" | "summary", count: number): void {
    this.run("insert into stats(type,count,ts) values(?,?,?)", [type, count, Date.now()]);
  }

  getUser(userId: string): UserRow | undefined {
    return this.get<UserRow>("select * from users where user_id=?", [userId]);
  }

  ensureUser(userId: string): void {
    const now = Date.now();
    this.run(
      `insert into users(user_id,summary,reflection_count,created_at,updated_at)
       values(?,?,?,?,?)
       on conflict(user_id) do nothing`,
      [userId, "User profile initializing...", 0, now, now]
    );
  }

  updateUserSummary(userId: string, summary: string): void {
    const now = Date.now();
    this.run(
      `insert into users(user_id,summary,reflection_count,created_at,updated_at)
       values(?,?,?,?,?)
       on conflict(user_id) do update set summary=excluded.summary,reflection_count=users.reflection_count+1,updated_at=excluded.updated_at`,
      [userId, summary, 0, now, now]
    );
  }

  userIds(): string[] {
    return this.all<{ user_id: string }>("select distinct user_id from memories where user_id is not null").map((row) => row.user_id);
  }
}
