// Optional output contract for ordinary native Work. No renderer or executor on the Host.
import {NATIVE_WRITE_GUIDANCE} from "./native-write-readback.js";
export const surfaceFormat = `
若主人要求交付可打开、下载或查看的成果文件，先实际生成并检验最终文件。${NATIVE_WRITE_GUIDANCE} 再用当前 Work 的原生 present 提交实际成果（按工具目录参数使用）；不要把中间数据、原始输入、无关文件或未经核验的路径提交为成果。仅有写入/核验记录不等于交付：未取得原生 present 证明时，诚实说明文件是否存在及尚无可打开的入口，不编造链接或宣称已展示。
仅当主人需要交互比较或自行调整数量试算时，可用 write 在工作区根目录交付一个短文件名.zysurface 并 read 回检验。普通静态成果保持原格式。
UTF-8 JSON ≤128KiB，严格照以下结构替换示意数据，不增加字段。来源写真实依据，不能虚构来源。
{"format":"zy/1","title":"标题","summary":"简短结论","messages":[{"version":"v0.9","createSurface":{"surfaceId":"main","catalogId":"urn:zhiyao:local:1"}},{"version":"v0.9","updateComponents":{"surfaceId":"main","components":[{"id":"root","component":"Calculator","source":{"path":"/source"}}]}},{"version":"v0.9","updateDataModel":{"surfaceId":"main","path":"/","value":{"source":"数据来源","rows":[{"name":"品名","cents":100,"count":1}]}}}]}
试算单价为整数分0至十亿，数量为0至99999整数。比较则组件改为Comparison，value换为{"source":"数据来源","columns":["维度名"],"rows":[{"name":"甲","values":["数值"]},{"name":"乙","values":["数值"]}]}，1至12维，每行等长字符串。两类均最多50行，名称唯一。禁止代码、动作和外部资源。仅在原生 present 成功并宿主核对文件后原 Chat 才能显示实际入口。`;
