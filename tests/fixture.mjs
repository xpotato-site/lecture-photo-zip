import {deflateSync} from 'node:zlib';
function crc32(bytes) {
  let n=0xffffffff;
  for(const x of bytes){n^=x;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}
  return (n^0xffffffff)>>>0;
}
function chunk(tag,bytes){
  const body=Buffer.concat([Buffer.from(tag),bytes]);
  const b=Buffer.alloc(8+body.length);b.writeUInt32BE(bytes.length,0);body.copy(b,4);
  b.writeUInt32BE(crc32(body),b.length-4);return b;
}
export function fixture(width,height) {
  const row=width*3+1;
  const pixels=Buffer.alloc(row*height);
  for(let y=0;y<height;y++){
    for(let x=0;x<width;x++){
      const fx=x/width,fy=y/height;
      const ref=fx>=.125&&fx<=.625&&Math.abs(fy-.2)<.008;
      const target=fx>=.25&&fx<=.5&&Math.abs(fy-.75)<.008;
      const border = x<6||y<6||x>width-7||y>height-7;
      const grid = x%40<1||y%40<1;
      const color=ref||target?[45,48,52]:border?[89,99,115]:grid?[218,215,208]:[243,241,235];
      const i=y*row+1+x*3;for(let c=0;c<3;c++)pixels[i+c]=color[c];
    }
  }
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
