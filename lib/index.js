/**
 * dsh-model-grid — node half.
 *
 * 无 host 侧逻辑：网格面板、用途标签与切换动作全在浏览器客户端（lib/client.js）。
 * 这个条目存在的唯一意义是让 Loader 加载本包，使 client-modules 能发现
 * package.json 里的 dsh.client 声明，并把浏览器 bundle 发给页面。
 */
const name = 'model-grid';

function apply() {}

export { name, apply };
export default { name, apply };
