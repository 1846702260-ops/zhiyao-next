// Optional output contract for ordinary native Work. No renderer or executor on the Host.
export const surfaceFormat = `
仅当主人需要交互比较或自行调整数量试算时，可用 write 在工作区根目录交付一个短文件名.zysurface 并 read 回检验。普通静态成果保持原格式。
UTF-8 JSON ≤128KiB，严格照以下结构替换示意数据，不增加字段。来源写真实依据，不能虚构来源。
{"format":"zy/1","title":"标题","summary":"简短结论","messages":[{"version":"v0.9","createSurface":{"surfaceId":"main","catalogId":"urn:zhiyao:local:1"}},{"version":"v0.9","updateComponents":{"surfaceId":"main","components":[{"id":"root","component":"Calculator","source":{"path":"/source"}}]}},{"version":"v0.9","updateDataModel":{"surfaceId":"main","path":"/","value":{"source":"数据来源","rows":[{"name":"品名","cents":100,"count":1}]}}}]}
试算单价为整数分0至十亿，数量为0至99999整数。比较则组件改为Comparison，value换为{"source":"数据来源","columns":["维度名"],"rows":[{"name":"甲","values":["数值"]},{"name":"乙","values":["数值"]}]}，1至12维，每行等长字符串。两类均最多50行，名称唯一。禁止代码、动作和外部资源。原Chat会显示文件入口，无需编造链接。`;
