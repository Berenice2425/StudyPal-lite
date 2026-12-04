export async function safeResponseJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text || !text.trim()) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    return { error: text || 'Invalid response from server.' };
  }
}
