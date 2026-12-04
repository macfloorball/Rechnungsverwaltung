import { hashPassword } from "better-auth/crypto";
import { exactKeys, fail, isUuid, sha256 } from "../domain/protocol.js";
import { keyedFingerprint, normalizeEmail, randomCode, validatePassword } from "./invitations.js";

const encoder=new TextEncoder();
export class D1PasswordResets {
  constructor(database,secret) {this.database=database;this.secret=secret;}
  async create(email) {
    email=normalizeEmail(email);
    const user=await this.database.prepare('SELECT id FROM "user" WHERE email=?').bind(email).first();
    if(!user)fail(404,"not_found");
    const id=crypto.randomUUID(),code=randomCode(),expiresAt=Date.now()+900000;
    await this.database.batch([
      this.database.prepare("UPDATE cloud_password_reset_tokens SET revoked_at=unixepoch()*1000 WHERE user_id=? AND consumed_at IS NULL AND revoked_at IS NULL").bind(user.id),
      this.database.prepare("INSERT INTO cloud_password_reset_tokens(id,token_hash,user_id,expires_at) VALUES(?,?,?,?)").bind(id,await sha256(encoder.encode(code)),user.id,expiresAt),
    ]);
    return{id,code,expiresAt};
  }
  async revoke(id) {
    if(!isUuid(id))fail(400,"invalid_request");
    const result=await this.database.prepare("UPDATE cloud_password_reset_tokens SET revoked_at=unixepoch()*1000 WHERE id=? RETURNING id").bind(id).all();
    if(!result.results.length)fail(404,"not_found");
    return{revoked:true};
  }
  async reset(body) {
    exactKeys(body,["requestId","token","password"]);
    if(!isUuid(body.requestId)||typeof body.token!=="string"||!/^[a-f0-9]{64}$/.test(body.token))fail(400,"invalid_request");
    validatePassword(body.password);
    const tokenHash=await sha256(encoder.encode(body.token));
    const fingerprint=await keyedFingerprint(this.secret,{version:1,purpose:"password-reset",requestId:body.requestId,tokenHash,password:body.password});
    const passwordHash=await hashPassword(body.password);
    try{
      await this.database.batch([
        this.database.prepare("INSERT INTO cloud_password_reset_requests(request_id,request_fingerprint,fingerprint_version,token_hash,password_hash) VALUES(?,?,1,?,?) ON CONFLICT(request_id) DO NOTHING").bind(body.requestId,fingerprint,tokenHash,passwordHash),
        this.database.prepare("SELECT request_id FROM cloud_password_reset_requests WHERE request_id=?").bind(body.requestId),
      ]);
    }catch{fail(400,"reset_rejected");}
    return{requestId:body.requestId,reset:true};
  }
}
