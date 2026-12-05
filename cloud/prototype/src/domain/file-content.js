import { createHash } from "node:crypto";
import { fail } from "./protocol.js";
import { FILE_IMAGE_LIMITS } from "./file-reservations.js";

export async function readVerified(body,expected) {
  const reader=body?.getReader();if(!reader)fail(400,"file_body_required");
  const chunks=[],hash=createHash("sha256");let size=0;
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>expected.size){await reader.cancel();fail(413,"file_size_mismatch");}
      hash.update(value);chunks.push(value);
    }
  }catch(error){await reader.cancel(error).catch(()=>{});throw error;}
  finally{reader.releaseLock();}
  if(size!==expected.size)fail(400,"file_size_mismatch");
  if(hash.digest("hex")!==expected.sha256)fail(400,"file_hash_mismatch");
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  await validateContent(bytes,expected.mime_type);return bytes;
}

const dimensions=(width,height)=>{
  if(width<1||height<1||width>FILE_IMAGE_LIMITS.maxWidth||height>FILE_IMAGE_LIMITS.maxHeight||width*height>FILE_IMAGE_LIMITS.maxPixels)fail(422,"image_dimensions");
};
const u32=(bytes,offset)=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(offset);
const crcTable=Uint32Array.from({length:256},(_,value)=>{for(let bit=0;bit<8;bit++)value=(value&1)?0xedb88320^(value>>>1):value>>>1;return value>>>0;});
function crc(bytes){let value=0xffffffff;for(const byte of bytes)value=crcTable[(value^byte)&255]^(value>>>8);return(value^0xffffffff)>>>0;}
async function png(bytes){
  if(bytes.length<45||![137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))fail(422,"invalid_png");
  let position=8,width,height,bits,color,interlace,ended=false,seenData=false,closedData=false,palette=false;
  const chunks=[];
  while(position<bytes.length){
    if(position+12>bytes.length)fail(422,"invalid_png");
    const length=u32(bytes,position),end=position+12+length;
    if(end>bytes.length)fail(422,"invalid_png");
    const type=new TextDecoder().decode(bytes.subarray(position+4,position+8));
    if(crc(bytes.subarray(position+4,end-4))!==u32(bytes,end-4))fail(422,"invalid_png");
    if(position===8&&type!=="IHDR")fail(422,"invalid_png");
    if(type==="IHDR"){
      if(position!==8||length!==13)fail(422,"invalid_png");
      width=u32(bytes,position+8);height=u32(bytes,position+12);dimensions(width,height);
      bits=bytes[position+16];color=bytes[position+17];interlace=bytes[position+20];
      const allowed={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
      if(!allowed[color]?.includes(bits)||bytes[position+18]!==0||bytes[position+19]!==0||![0,1].includes(interlace))fail(422,"invalid_png");
    }else if(type==="PLTE"){
      if(palette||seenData||length<3||length>768||length%3||[0,4].includes(color)||(color===3&&length/3>2**bits))fail(422,"invalid_png");palette=true;
    }else if(type==="IDAT"){
      if(closedData)fail(422,"invalid_png");seenData=true;chunks.push(bytes.subarray(position+8,end-4));
    }else if(type==="IEND"){
      if(length!==0||!seenData||end!==bytes.length)fail(422,"invalid_png");ended=true;
    }else{
      if((bytes[position+4]&32)===0)fail(422,"invalid_png");
      if(seenData)closedData=true;
    }
    position=end;
  }
  if(!ended||(color===3&&!palette))fail(422,"invalid_png");
  const channels={0:1,2:3,3:1,4:2,6:4}[color];
  const passes=interlace?[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]]:[[0,0,1,1]];
  const rowStarts=[];let expected=0;
  for(const [x,y,dx,dy]of passes){
    const w=Math.max(0,Math.ceil((width-x)/dx)),h=Math.max(0,Math.ceil((height-y)/dy));
    if(w&&h){const size=Math.ceil(w*channels*bits/8);for(let row=0;row<h;row++){rowStarts.push(expected);expected+=size+1;}}
  }
  const compressed=new Uint8Array(chunks.reduce((sum,c)=>sum+c.length,0));let cursor=0;
  for(const chunk of chunks){compressed.set(chunk,cursor);cursor+=chunk.length;}
  // Small compressed input chunks bound decoder output bursts; never allocate
  // an entire 4000x4000 RGBA16 raster (128 MB) inside a 128 MB Worker.
  let inputOffset=0,total=0,row=0;
  const input=new ReadableStream({pull(controller){
    if(inputOffset===compressed.length){controller.close();return;}
    const end=Math.min(compressed.length,inputOffset+2048);
    controller.enqueue(compressed.subarray(inputOffset,end));inputOffset=end;
  }});
  const reader=input.pipeThrough(new DecompressionStream("deflate")).getReader();
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      if(total+value.length>expected){await reader.cancel();fail(422,"invalid_png");}
      while(row<rowStarts.length&&rowStarts[row]<total+value.length){
        if(value[rowStarts[row]-total]>4){await reader.cancel();fail(422,"invalid_png");}row++;
      }
      total+=value.length;
    }
  }catch{fail(422,"invalid_png");}
  if(total!==expected||row!==rowStarts.length)fail(422,"invalid_png");
}
function jpeg(bytes){
  if(bytes.length<12||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)fail(422,"invalid_jpeg");
  let p=2,found=false,scan=false;const components=new Set();
  while(p<bytes.length-2){
    if(bytes[p++]!==255)fail(422,"invalid_jpeg");while(bytes[p]===255)p++;
    const marker=bytes[p++];if(marker===217)break;
    if(marker===1||(marker>=208&&marker<=215))continue;
    if(p+2>bytes.length)fail(422,"invalid_jpeg");const length=(bytes[p]<<8)|bytes[p+1];
    if(length<2||p+length>bytes.length-2)fail(422,"invalid_jpeg");
    if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){
      const count=bytes[p+7];
      if(found||length<11||count<1||count>4||length!==8+3*count||![8,12,16].includes(bytes[p+2]))fail(422,"invalid_jpeg");
      for(let component=0;component<count;component++){
        const id=bytes[p+8+component*3],sampling=bytes[p+9+component*3];
        if(components.has(id)||(sampling>>4)<1||(sampling>>4)>4||(sampling&15)<1||(sampling&15)>4)fail(422,"invalid_jpeg");components.add(id);
      }
      dimensions((bytes[p+5]<<8)|bytes[p+6],(bytes[p+3]<<8)|bytes[p+4]);found=true;
    }
    if(marker===218){
      const count=bytes[p+2],seen=new Set();
      if(!found||count<1||count>components.size||length!==6+2*count)fail(422,"invalid_jpeg");
      for(let component=0;component<count;component++){
        const id=bytes[p+3+component*2];if(!components.has(id)||seen.has(id))fail(422,"invalid_jpeg");seen.add(id);
      }
    }
    p+=length;
    if(marker===218){
      scan=true;let entropy=0;
      while(p<bytes.length-2){
        if(bytes[p]!==255){p++;entropy++;continue;}
        const next=bytes[p+1];if(next===0){entropy++;p+=2;continue;}if(next>=208&&next<=215){p+=2;continue;}
        break;
      }
      if(entropy===0)fail(422,"invalid_jpeg");
    }
  }
  if(!found||!scan||p!==bytes.length-2)fail(422,"invalid_jpeg");
}
export async function validateContent(bytes,mime){
  if(mime==="application/pdf"){
    const start=new TextDecoder().decode(bytes.subarray(0,8)),tail=new TextDecoder().decode(bytes.subarray(Math.max(0,bytes.length-1024)));
    if(!/^%PDF-[12]\.[0-9]/.test(start)||!/%%EOF\s*$/.test(tail))fail(422,"invalid_pdf");
  }else if(mime==="image/png")await png(bytes);
  else if(mime==="image/jpeg")jpeg(bytes);
  else fail(415,"unsupported_file_type");
}
