// Counts protocol boundaries, never parses or retains pixel contents. A TCP chunk
// need not start with a framebuffer header; conversely, arbitrary image bytes can
// start with zero. Only attest that this connection was sent a framebuffer;
// whether it actually decoded and rendered is the trusted client's separate ACK.
export class FirstFramebuffer {
  #buf=Buffer.alloc(0);#phase=0;
  sent=false;invalid=false;
  observe(chunk){
    if(this.sent||this.invalid)return;
    let off=0;
    while(off<chunk.length&&!this.sent&&!this.invalid){
      let n=12,header=0;
      if(this.#phase===1){header=1;n=this.#buf.length?1+this.#buf[0]:1;}
      if(this.#phase===2)n=4;
      if(this.#phase===3){header=24;n=this.#buf.length<24?24:24+this.#buf.readUInt32BE(20);}
      if(this.#phase===4){
        if(!this.#buf.length){header=1;n=1;}
        else switch(this.#buf[0]){
          case 0:header=4;n=4;break;
          case 1:header=6;n=this.#buf.length<6?6:6+6*this.#buf.readUInt16BE(4);break;
          case 2:case 150:n=1;break;
          case 3:header=8;n=this.#buf.length<8?8:8+Math.abs(this.#buf.readInt32BE(4));break;
          case 248:header=9;n=this.#buf.length<9?9:9+this.#buf[8];break;
          case 250:n=4;break;
          default:this.invalid=true;return;
        }
      }
      if(n>65536){this.invalid=true;this.#buf=Buffer.alloc(0);return;}
      const need=Math.min(chunk.length-off,n-this.#buf.length);
      if(need){this.#buf=Buffer.concat([this.#buf,chunk.subarray(off,off+need)]);off+=need;}
      if(this.#buf.length<n)return;
      if(header&&this.#buf.length===header){
        if(this.#phase===1&&this.#buf[0] || this.#phase===3&&this.#buf.readUInt32BE(20) ||
           this.#phase===4&&(header===1||this.#buf[0]===1&&this.#buf.readUInt16BE(4)||this.#buf[0]===3&&this.#buf.readInt32BE(4)||this.#buf[0]===248&&this.#buf[8]))continue;
      }
      if(this.#phase===0&&this.#buf.toString()!=='RFB 003.008\n'){this.invalid=true;return;}
      if(this.#phase===4 && this.#buf[0]===0 && this.#buf.readUInt16BE(2)>0)this.sent=true;
      this.#phase=Math.min(4,this.#phase+1);this.#buf=Buffer.alloc(0);
    }
  }
}
