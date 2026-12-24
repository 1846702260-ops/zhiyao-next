import {join} from 'node:path';

// Use only on a verified isolated profile. Never enable by a request flag.
export function controlOverlay(shared, bridgeDir) {
  if (shared.split('          - id: persona').length < 2 ||
      !shared.includes('id: dsh-go-companion\n')) throw Error('Missing Chat preset');
  shared = shared.replace('          - id: persona', `          - id: zy-read
            name: ${join(bridgeDir,'lib','companion','control.js')}
          - id: restrict-chat
            name: '@deepseek-ai/dsh-tool-registry-native'
            config:
              allow: [zy_read]
          - id: persona`);
  shared += `
    - id: zy-policy
      name: ${join(bridgeDir,'lib','companion','control-policy.js')}
    - id: preset-zy-analysis
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: zy-analysis
        name: 只读分析
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config:
              complete: true
              includeRuntimeContext: false
              prefix: 只分析所给资料，直接用自然语言回答，缺少证据要说明。
          - id: deny-tools
            name: '@deepseek-ai/dsh-tool-registry-native'
            config:
              allow: []
`;
  return shared;
}
