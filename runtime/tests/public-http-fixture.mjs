// Unit-only replacement at the native response boundary. Actual DNS / HTTP
// behavior is tested separately against rc4 and the real pinned reader.
export const publicHttpFixtureFields={
 limits:{maxResponseBytes:1048576,maxBodyChars:400000,userAgent:'synthetic-fixture'},
 followAndRead(){throw new Error('unit fixture only');},
 requestOnce(){throw new Error('unit fixture only');},
 readCapped(){throw new Error('unit fixture only');}
};
