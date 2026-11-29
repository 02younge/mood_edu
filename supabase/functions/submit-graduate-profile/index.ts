import { createClient } from 'npm:@supabase/supabase-js@2.95.3';

const origin = 'https://02younge.github.io';
const cors = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
  'Vary': 'Origin',
};
const reply = (status: number, message: string) => Response.json({message},{status,headers:cors});
const types: Record<string,string> = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp'};
const maxFile = 5 * 1024 * 1024;
const maxBody = 7 * maxFile + 65536;
async function validImage(file: File) {
  if (!Object.hasOwn(types,file.type) || !file.size || file.size > maxFile) return false;
  const b = new Uint8Array(await file.slice(0,12).arrayBuffer());
  const ascii = new TextDecoder().decode(b);
  if (file.type === 'image/png') return [137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v);
  if (file.type === 'image/jpeg') return b[0]===255 && b[1]===216 && b[2]===255;
  return ascii.startsWith('RIFF') && ascii.slice(8,12)==='WEBP';
}
Deno.serve(async req => {
  if (req.headers.get('origin') !== origin) return reply(403,'교육협회 홈페이지에서 다시 제출해 주세요.');
  if (req.method === 'OPTIONS') return new Response(null,{status:204,headers:cors});
  if (req.method !== 'POST') return reply(405,'잘못된 요청입니다.');
  const type = req.headers.get('content-type') || '';
  if (!type.startsWith('multipart/form-data;')) return reply(400,'신청 내용을 확인해 주세요.');
  const length = Number(req.headers.get('content-length'));
  if (length > maxBody) return reply(413,'사진 용량을 확인해 주세요.');
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('MW_BACKEND_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return reply(503,'접수 연결을 확인할 수 없습니다.');
  const db = createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key+':graduate:'+ip));
  const fingerprint = Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  const limit = await db.rpc('mw_reserve_guest_profile',{fingerprint});
  if (limit.error) return reply(503,'접수 연결을 확인할 수 없습니다.');
  if (!limit.data) return reply(429,'잠시 후 다시 제출해 주세요.');
  let form: FormData;
  try {
    let bytes = 0;
    const bounded = req.body!.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
      transform(chunk,controller) {
        bytes += chunk.byteLength;
        if (bytes > maxBody) throw new Error('size');
        controller.enqueue(chunk);
      }
    }));
    form = await new Response(bounded,{headers:{'content-type':type}}).formData();
  } catch { return reply(400,'사진 용량과 신청 내용을 확인해 주세요.'); }

  const profile: Record<string, unknown> = {photo:''};
  for (const [name,max,required] of [['name',80,true],['specialty',160,true],['course',200,true],['bio',3000,true],['website',500,false],['review_email',254,true]] as const) {
    const value = form.get(name);
    if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
      return reply(400,'필수 항목과 글자 수를 확인해 주세요.');
    }
    profile[name] = value.trim();
  }
  if (form.get('consent') !== 'yes' || form.get('website_check') ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(profile.review_email))) {
    return reply(400,'회신 이메일과 공개 동의를 확인해 주세요.');
  }
  if (profile.website) {
    try {
      const site = new URL(String(profile.website));
      if (site.protocol !== 'https:' || site.username || site.password) throw Error();
    } catch { return reply(400,'공개 링크는 https 주소를 입력해 주세요.'); }
  }
  const cover = form.getAll('cover_file').filter(file=>file instanceof File && file.name);
  const gallery = form.getAll('gallery_files').filter(file=>file instanceof File && file.name);
  if (cover.length > 1 || gallery.length > 6 ||
      (await Promise.all([...cover,...gallery].map(validImage))).some(valid=>!valid)) {
    return reply(400,'대표 1장, 추가 6장까지 5MB 이하의 JPG·PNG·WEBP 사진으로 첨부해 주세요.');
  }
  // Internal record for the existing moderation system. No account or email is issued to the applicant.
  const account = await db.auth.admin.createUser({email:'guest-'+crypto.randomUUID()+'@profiles.invalid',app_metadata:{graduate_profile_guest:true}});
  const id = account.data?.user?.id;
  if (account.error || !id) return reply(503,'프로필을 접수하지 못했습니다. 다시 시도해 주세요.');
  const bucket = db.storage.from('mw-graduate-photos');
  const uploaded: string[] = [];
  try {
    for (const file of [...cover,...gallery]) {
      const path = id+'/'+crypto.randomUUID()+'.'+types[file.type];
      const result = await bucket.upload(path,file,{contentType:file.type});
      if (result.error) throw result.error;
      uploaded.push(path);
    }
    profile.cover_path = cover.length ? uploaded[0] : '';
    profile.gallery_paths = uploaded.slice(cover.length);
    const saved = await db.from('mw_edu_profile_submissions').insert({user_id:id,profile});
    if (saved.error) throw saved.error;
    return reply(201,'프로필을 접수했어요. 교육협회 확인 후 승인되면 디렉토리에 공개됩니다.');
  } catch {
    if (uploaded.length) await bucket.remove(uploaded);
    await db.auth.admin.deleteUser(id);
    return reply(503,'프로필을 접수하지 못했습니다. 다시 시도해 주세요.');
  }
});
