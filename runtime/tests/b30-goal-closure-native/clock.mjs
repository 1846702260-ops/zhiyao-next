// Only imported by the disposable loopback rc.4 fixture child process.
// Never alters the host clock or production code.
const offset=Number(process.env.ZY_B30_FIXTURE_CLOCK_OFFSET);
if(!Number.isFinite(offset)||process.env.ZY_B30_FIXTURE_ONLY!=='1')throw Error('fixture clock must be isolated');
const real=Date.now.bind(Date);
Date.now=()=>real()+offset;
