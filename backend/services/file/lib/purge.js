// Purging soft-deleted files and folders.
//
// A soft delete sets isDeleted: true and deletedAt. The TTL index below makes
// MongoDB remove each such document FILE_PURGE_DAYS after its deletedAt (the
// TTL monitor runs about once a minute). It is partial on isDeleted: true, so
// a live node can never be purged, whatever its deletedAt.
//
// The index is created here at startup, not in the schema: expireAfterSeconds
// comes from the environment, and createIndex with a different value fails
// with IndexOptionsConflict, which would stop the service from starting.
// Here a changed value is applied with collMod instead.
import File from "../models/File.js";

export const PURGE_INDEX_NAME = "deletedAt_ttl";
const DAY_SECONDS = 24 * 60 * 60;

/** Whole days, at least 1 (default 30). */
export function purgeDays(raw = process.env.FILE_PURGE_DAYS) {
  const days = Math.floor(Number(raw));
  return Number.isFinite(days) && days >= 1 ? days : 30;
}

/** Create the TTL index, or update its expireAfterSeconds. Returns "created" | "updated" | "unchanged". */
export async function ensurePurgeIndex({ days = purgeDays() } = {}) {
  const expireAfterSeconds = days * DAY_SECONDS;
  const indexes = await File.collection.indexes().catch((err) => {
    if (err?.codeName === "NamespaceNotFound" || err?.code === 26) return []; // no collection yet
    throw err;
  });
  const existing = indexes.find((index) => index.name === PURGE_INDEX_NAME);

  if (!existing) {
    await File.collection.createIndex(
      { deletedAt: 1 },
      { name: PURGE_INDEX_NAME, expireAfterSeconds, partialFilterExpression: { isDeleted: true } }
    );
    console.log(`[file] purge: soft-deleted files are removed ${days} day(s) after deletion (TTL index created)`);
    return "created";
  }
  if (existing.expireAfterSeconds !== expireAfterSeconds) {
    await File.db.db.command({
      collMod: File.collection.collectionName,
      index: { name: PURGE_INDEX_NAME, expireAfterSeconds },
    });
    console.log(`[file] purge: TTL changed to ${days} day(s)`);
    return "updated";
  }
  return "unchanged";
}

/**
 * Give deletedAt to nodes soft-deleted before the field existed, so the TTL
 * index covers them. They get "now", not their updatedAt: nothing is purged
 * sooner than FILE_PURGE_DAYS after this runs. Never bumps updatedAt.
 */
export async function backfillDeletedAt() {
  const result = await File.updateMany(
    { isDeleted: true, deletedAt: null },
    { $set: { deletedAt: new Date() } },
    { timestamps: false }
  );
  if (result.modifiedCount) {
    console.log(`[file] purge: gave deletedAt to ${result.modifiedCount} soft-deleted node(s)`);
  }
  return result.modifiedCount;
}
