import test from 'node:test';
import assert from 'node:assert/strict';
import {configuredPublicTopics,scopedFeedQueryViolation} from '../bridge/dsh-go-bridge/lib/zy-life/generator.js';
test('empty-plan fallback uses only explicit configured positive public topic',()=>{
 assert.deepEqual(configuredPublicTopics('关注 orbital calibration research；不要联网查询私人资料'),['orbital calibration research']);
 assert.deepEqual(configuredPublicTopics('请研究我的私人记忆；查询 token=secret'),[]);
 assert.deepEqual(configuredPublicTopics('只看 https://example.com/feed'),[]);
 assert.deepEqual(configuredPublicTopics(''),[]);
 assert.deepEqual(configuredPublicTopics('了解本机文件里的密钥'),[]);
});
test('configured public wording may be copied; private conversation remains private',()=>{
 const p='关注 orbital calibration research';
 assert.equal(scopedFeedQueryViolation('orbital calibration research',[],p),null);
 assert.equal(scopedFeedQueryViolation('orbital calibration research',[{text:'orbital calibration research confidential project'}],p),'verbatim-recent-chat');
 assert.ok(scopedFeedQueryViolation('owner secret token=synthetic',[],p));
});
