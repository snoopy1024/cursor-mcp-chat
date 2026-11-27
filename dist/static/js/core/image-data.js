// 把服务器上已有的图片（待发送卡片 / 撤回回来的图）读回 base64。
// 只在“待发送卡片以回复方式发出”时用：回复走 websocket，需要带图片本体。
export async function urlToImageData({ url, name, type }) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`图片读取失败 (${res.status})`);
  const blob = await res.blob();
  const data = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
  return { name: name || 'image.png', type: blob.type || type || 'image/png', size: blob.size, data };
}
