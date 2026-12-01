import assert from 'node:assert/strict';

export function readStoredZip(bytes) {
  let offset=0;
  const result=[];
  while(offset+30<=bytes.length&&bytes.readUInt32LE(offset)===0x04034b50){
    const flags=bytes.readUInt16LE(offset+6), method=bytes.readUInt16LE(offset+8);
    assert.equal(flags&0x800,0x800,'UTF-8 names flag');
    assert.equal(flags&0x8,0,'local headers include declared size');
    assert.equal(method,0,'STORE must preserve bytes');
    const size=bytes.readUInt32LE(offset+18), plain=bytes.readUInt32LE(offset+22);
    assert.equal(size,plain);
    const nameLength=bytes.readUInt16LE(offset+26), extra=bytes.readUInt16LE(offset+28);
    const name=bytes.subarray(offset+30,offset+30+nameLength).toString('utf8');
    const dataOffset=offset+30+nameLength+extra;
    result.push({name,bytes:bytes.subarray(dataOffset,dataOffset+size),offset,crc:bytes.readUInt32LE(offset+14)});
    offset=dataOffset+size;
  }
  const centralStart=offset;
  for(const row of result){
    assert.equal(bytes.readUInt32LE(offset),0x02014b50,'central record');
    assert.equal(bytes.readUInt16LE(offset+8)&0x800,0x800);
    assert.equal(bytes.readUInt16LE(offset+10),0);
    assert.equal(bytes.readUInt32LE(offset+16),row.crc);
    assert.equal(bytes.readUInt32LE(offset+20),row.bytes.length);
    assert.equal(bytes.readUInt32LE(offset+42),row.offset);
    const nl=bytes.readUInt16LE(offset+28),el=bytes.readUInt16LE(offset+30),cl=bytes.readUInt16LE(offset+32);
    assert.equal(bytes.subarray(offset+46,offset+46+nl).toString('utf8'),row.name);
    offset+=46+nl+el+cl;
  }
  assert.equal(bytes.readUInt32LE(offset),0x06054b50,'end of central directory');
  assert.equal(bytes.readUInt16LE(offset+10),result.length);
  assert.equal(bytes.readUInt32LE(offset+12),offset-centralStart);
  assert.equal(bytes.readUInt32LE(offset+16),centralStart);
  assert.equal(bytes.length,offset+22+bytes.readUInt16LE(offset+20));
  return result;
}
