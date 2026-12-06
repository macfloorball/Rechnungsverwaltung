export class R2ObjectStore {
  constructor(bucket) { this.bucket = bucket; }
  put(key, bytes, contentType, sha256) { return this.bucket.put(key, bytes, { httpMetadata: { contentType }, ...(sha256?{sha256}:{}) }); }
  createIfAbsent(key,bytes,contentType,sha256) {
    return this.bucket.put(key,bytes,{httpMetadata:{contentType},sha256,onlyIf:{etagDoesNotMatch:"*"}});
  }
  get(key) { return this.bucket.get(key); }
  head(key) { return this.bucket.head(key); }
  delete(key) { return this.bucket.delete(key); }
}
