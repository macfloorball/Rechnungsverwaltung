export class R2ObjectStore {
  constructor(bucket) { this.bucket = bucket; }
  put(key, bytes, contentType) { return this.bucket.put(key, bytes, { httpMetadata: { contentType } }); }
  get(key) { return this.bucket.get(key); }
  delete(key) { return this.bucket.delete(key); }
}
