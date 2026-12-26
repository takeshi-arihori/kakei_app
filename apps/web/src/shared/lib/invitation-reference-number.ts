/**
 * 招待の照合番号を作る（#246 §6）。Ownerと宛先が同じ招待を見ていることを確かめるUI上の補助で、認証・認可の根拠ではない。
 * @param invitationId 検査済みの小文字UUIDv4。
 * @returns 先頭8文字を大文字にし、4文字ずつ区切った番号。
 */
export const invitationReferenceNumber = (invitationId: string): string => {
  const head = invitationId.slice(0, 8).toUpperCase();
  return `${head.slice(0, 4)}-${head.slice(4)}`;
};
