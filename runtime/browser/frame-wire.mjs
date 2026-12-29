// Recognize protocol boundaries, not TCP chunk boundaries. No framebuffer, name
// or clipboard is retained. This only attests delivery; the client's noVNC
// canvas callback must separately confirm an actual decoded render.
export class FirstFramebuffer {
  sent=false;invalid=false;
  constructor(){
    this.read(12,b=>{
      if(b.toString()!=='RFB 003.008\n')return this.stop();
      this.read(1,types=>{
        if(!types[0])return this.stop();
        this.skip(types[0],()=>this.read(4,security=>{
          if(security.readUInt32BE(0)!==0)return this.stop();
          this.read(24,init=>this.skip(init.readUInt32BE(20),()=>this.message()));
        }));
      });
    });
  }
  stop(){this.invalid=true;this.buf=null;}
  read(n,done){this.left=n;this.buf=Buffer.alloc(n);this.done=done;}
  skip(n,done){
    if(n>65536)return this.stop();
    if(!n)return done();
    this.left=n;this.buf=null;this.done=done;
  }
  message(){
    this.read(1,b=>{
      const next=()=>this.message();
      switch(b[0]){
        case 0:return this.read(3,h=>{if(h.readUInt16BE(1))this.sent=true;else next();});
        case 1:return this.read(5,h=>this.skip(6*h.readUInt16BE(3),next));
        case 2:case 150:return next();
        case 3:return this.read(7,h=>this.skip(Math.abs(h.readInt32BE(3)),next));
        case 248:return this.read(8,h=>this.skip(h[7],next));
        case 250:return this.skip(3,next);
        default:return this.stop();
      }
    });
  }
  observe(chunk){
    for(let at=0;at<chunk.length&&!this.sent&&!this.invalid;){
      const n=Math.min(chunk.length-at,this.left);
      if(this.buf)chunk.copy(this.buf,this.buf.length-this.left,at,at+n);
      this.left-=n;at+=n;
      if(!this.left)this.done(this.buf);
    }
  }
}
