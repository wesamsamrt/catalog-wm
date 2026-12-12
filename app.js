(() => {
  const cfg = window.SHOP_CONFIG || {};
  const client = window.supabase?.createClient(cfg.supabaseUrl, cfg.supabasePublishableKey);
  const imageCacheReady = (() => {
    if (window.WesamImageCache) return Promise.resolve(window.WesamImageCache);
    return new Promise(resolve => { const script=document.createElement('script');script.src='image-cache.js?v=3';script.onload=()=>resolve(window.WesamImageCache||null);script.onerror=()=>resolve(null);document.head.append(script); });
  })();
  const PAGE = Number(cfg.pageSize) > 0 ? Number(cfg.pageSize) : 24;
  const CATALOG_CACHE_KEY = 'wesam-catalog-meta-v2';
  const money = value => `${new Intl.NumberFormat('ar-SA',{maximumFractionDigits:2}).format(Number(value)||0)} ر.س`;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const $ = id => document.getElementById(id);
  const state = { catalog:[], products:[], offset:0, hasMore:true, busy:false, term:'', category:'', categories:[], cart:readCart(), toastTimer:null, imageCache:new Map(), imagePending:new Set(), imageObserver:null };
  let checkoutChannel='site',backgroundImagePreloadStarted=false,visitorHeartbeat=null;
  function getVisitorSessionId(){try{let id=sessionStorage.getItem('wesam-visitor-session');if(!id){id=crypto.randomUUID();sessionStorage.setItem('wesam-visitor-session',id);}return id;}catch{return null;}}
  async function pingVisitorSession(){if(!client||document.visibilityState!=='visible')return;const sessionId=getVisitorSessionId();if(!sessionId)return;const {error}=await client.rpc('track_store_visit',{p_session_id:sessionId});if(error)console.warn('Visitor counter is not enabled yet.');}
  function startVisitorTracking(){if(!client||visitorHeartbeat)return;pingVisitorSession();visitorHeartbeat=setInterval(pingVisitorSession,45000);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')pingVisitorSession();});}

  async function preloadCatalogImagesInBackground(){
    if(backgroundImagePreloadStarted||!client||!navigator.onLine||!state.catalog.length)return;
    backgroundImagePreloadStarted=true;
    try{
      const cache=await imageCacheReady,products=state.catalog.filter(p=>p?.id&&p.image),ids=products.map(p=>String(p.id)),saved=await cache?.getMany?.(ids)||{};
      const missing=products.filter(p=>saved[String(p.id)]?.source!==String(p.image||'')||!cache?.isFresh(saved[String(p.id)])).filter(p=>!state.imageCache.has(String(p.id))&&!state.imagePending.has(String(p.id))).map(p=>String(p.id));
      for(let start=0;start<missing.length;start+=40){
        if(!navigator.onLine)break;const batch=missing.slice(start,start+40);
        try{const{data,error}=await client.from('store_products').select('id,image').in('id',batch);if(error)continue;const rows=data||[];
          for(let i=0;i<rows.length;i+=3)await Promise.all(rows.slice(i,i+3).map(async row=>{const id=String(row.id),raw=row.image||'';if(!raw)return;try{const blob=await cache?.toThumbnail([imageUrl(raw,900,76),originalImageUrl(raw)],900,.76);if(blob)await cache.put(id,blob,raw);}catch{}}));
        }catch{}
      }
    }finally{backgroundImagePreloadStarted=false;}
  }
  const productName = p => p.type || (p.product_code ? `صنف ${p.product_code}` : 'منتج إكسسوارات');
  const label = p => [p.model,p.color].filter(Boolean).join(' · ') || productName(p);
  const originalImageUrl = raw => {
    if (!raw) return '';
    const s = String(raw).trim();
    if (/^(https?:\/\/|blob:)/i.test(s) || s.startsWith('data:image/')) return s;
    const m = s.match(/(?:storage\/v1\/object\/public\/)([^/]+)\/(.+)$/);
    const bucket = m?.[1] || cfg.storageBucket;
    const path = m?.[2] || s.replace(/^\/+/, '');
    return bucket && client ? client.storage.from(bucket).getPublicUrl(path).data.publicUrl : '';
  };
  const imageUrl = (raw,width=480,quality=70) => {
    const src=originalImageUrl(raw);if(!src||src.startsWith('data:image/'))return src;
    try{const url=new URL(src);if(!url.pathname.includes('/storage/v1/object/public/'))return src;url.pathname=url.pathname.replace('/storage/v1/object/public/','/storage/v1/render/image/public/');url.searchParams.set('width',String(width));url.searchParams.set('quality',String(quality));url.searchParams.set('resize','contain');return url.href;}catch{return src;}
  };
  function handleImageError(img,raw,width=480,quality=70){const original=originalImageUrl(raw);if(original&&img.dataset.fallback!=='1'&&img.src!==original){img.dataset.fallback='1';img.src=original;return;}img.replaceWith(Object.assign(document.createElement('span'),{className:'image-placeholder',textContent:'▧'}));}
  function readCart(){ try { const v=JSON.parse(localStorage.getItem('store-cart-v2')||'[]'); return Array.isArray(v)?v.filter(x=>x&&x.id&&Number(x.qty)>0):[]; } catch { return []; } }
  function saveCart(){ localStorage.removeItem('store-whatsapp-order-session');localStorage.setItem('store-cart-v2',JSON.stringify(state.cart)); renderCart(); }
  function toast(message){const el=$('toast');el.textContent=message;el.classList.add('show');clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>el.classList.remove('show'),2400);}
  function setNotice(message=''){const n=$('notice');n.textContent=message;n.hidden=!message;}
  function showLoading(on){$('loading').hidden=!on;state.busy=on;}
  const groupKey=p=>{const category=String(p.category||'').trim().toLocaleLowerCase();return p.product_code?'code:'+category+'|'+String(p.product_code).trim().toLocaleLowerCase():'id:'+category+'|'+p.id;};
  function groupProducts(rows){const map=new Map();for(const p of rows){const key=groupKey(p);if(!map.has(key))map.set(key,{key,code:p.product_code||'',category:p.category||'',products:[],brands:new Map()});const g=map.get(key);if(!g.products.some(x=>String(x.id)===String(p.id)))g.products.push(p);const brand=String(p.company||'').trim();if(brand){const brandKey=brand.toLocaleLowerCase();if(!g.brands.has(brandKey))g.brands.set(brandKey,brand);}}return [...map.values()];}
  function detailUrl(p){const u=new URL('product.html',location.href);u.searchParams.set('id',p.id);if(p.product_code)u.searchParams.set('code',p.product_code);if(p.company)u.searchParams.set('company',p.company);return u.href;}
  function renderProducts(){
    const grid=$('product-grid');grid.replaceChildren();const groups=groupProducts(state.products);
    if($('sort').value==='price-low')groups.sort((a,b)=>Math.min(...a.products.map(x=>Number(x.price)||0))-Math.min(...b.products.map(x=>Number(x.price)||0)));
    if($('sort').value==='price-high')groups.sort((a,b)=>Math.max(...b.products.map(x=>Number(x.price)||0))-Math.max(...a.products.map(x=>Number(x.price)||0)));
    for(const g of groups){const p=g.products[0],rawImage=state.imageCache.get(String(p.id)),pic=imageUrl(rawImage,480,68),prices=g.products.map(x=>Number(x.price)).filter(Number.isFinite),low=Math.min(...prices),high=Math.max(...prices),priceLabel=g.products.every(x=>x.price!==null&&Number(x.price)>0)?(low===high?money(low):`${money(low)} – ${money(high)}`):'السعر عند الطلب',modelCount=(p.models||[]).length,colorCount=(p.colors||[]).length,brandNames=[...g.brands.values()],optionLabel=brandNames.length>1?`${brandNames.length} ماركات`:modelCount?`${modelCount} موديل`:colorCount?`${colorCount} لون`:'خيار واحد';const card=document.createElement('a');card.className='product-card grouped-card';card.dataset.productId=String(p.id);card.href=detailUrl(p);card.setAttribute('aria-label',`عرض خيارات ${productName(p)}${brandNames.length>1?`، ${brandNames.length} ماركات`:''}`);card.innerHTML=`<div class="product-image">${pic?`<img loading="lazy" decoding="async" src="${esc(pic)}" alt="${esc(productName(p))}" />`:`<span class="image-placeholder" aria-label="جارٍ تحميل الصورة">▧</span>`}${g.category?`<span class="product-category">${esc(g.category)}</span>`:''}<span class="model-count">${esc(optionLabel)}</span></div><div class="product-content"><h3 class="product-title">${esc(productName(p))}</h3><div class="product-meta">${g.code?`<span class="product-code">كود المنتج: ${esc(g.code)}</span>`:''}${brandNames.length>1?`<span>الماركات: ${esc(brandNames.join('، '))}</span>`:brandNames.length?`<span>الماركة: ${esc(brandNames[0])}</span>`:''}${colorCount?`<span>${colorCount} ألوان</span>`:''}</div><div class="product-bottom"><span class="price">${priceLabel}${priceLabel==='السعر عند الطلب'?'':'<small>/ للوحدة</small>'}</span><span class="view-models">عرض الخيارات <b>←</b></span></div></div>`;card.querySelector('img')?.addEventListener('error',e=>handleImageError(e.currentTarget,rawImage,480,68));grid.append(card);}
    $('result-count').textContent=groups.length?`عرض ${new Intl.NumberFormat('ar-SA').format(groups.length)} مجموعة`:'';$('empty').hidden=groups.length!==0||state.busy;$('load-more').hidden=!state.hasMore||groups.length===0;
    observeProductImages();
  }
  function addToCart(p,qty=1){const found=state.cart.find(x=>String(x.id)===String(p.id)&&(x.model||'')===(p.model||'')&&(x.color||'')===(p.color||''));if(found)found.qty+=qty;else state.cart.push({id:p.id,qty,model:p.model||'',color:p.color||'',name:productName(p),title:`${productName(p)}${p.model?` · ${p.model}`:''}${p.color?` · ${p.color}`:''}`,code:p.product_code||'',company:p.company||'',price:Number(p.price)>0?Number(p.price):null,image:p.image||''});saveCart();toast('تمت إضافة المنتج إلى السلة');}
  function cartCount(){return state.cart.reduce((n,x)=>n+Number(x.qty),0)}
  function cartGroupKey(item){const name=item.name||(item.title||'').split(' · ')[0];const identity=item.code?`${String(item.code).trim()}\u0000${String(item.company||'').trim().toLocaleLowerCase()}\u0000${name}`:`id:${item.id}\u0000${name}`;return `${identity}\u0000${item.model||''}`;}
  function renderCart(){
    $('cart-count').textContent=cartCount();$('drawer-count').textContent=`(${cartCount()})`;$('cart-items').replaceChildren();$('cart-empty').hidden=state.cart.length>0;$('cart-footer').hidden=state.cart.length===0;
    const groups=new Map();for(const item of state.cart){const key=cartGroupKey(item);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);}let total=0,hasUnpriced=false;
    for(const items of groups.values()){
      const first=items[0],pic=imageUrl(first.image,140,62),groupUnpriced=items.some(x=>!(Number(x.price)>0)),groupTotal=items.reduce((sum,x)=>sum+(Number(x.price)>0?Number(x.price):0)*Number(x.qty||0),0);if(groupUnpriced)hasUnpriced=true;else total+=groupTotal;
      const name=first.name||(first.title||'').split(' · ')[0],title=`${name}${first.model?` · ${first.model}`:''}`,line=document.createElement('div');line.className='cart-row';
      line.innerHTML=`${pic?`<img class="cart-thumb" src="${esc(pic)}" alt="" />`:'<span class="cart-thumb image-placeholder">▧</span>'}<div class="cart-info"><strong>${esc(title)}</strong><small>${first.code?`الكود: ${esc(first.code)} · `:''}${items.length===1?(Number(first.price)>0?`${money(first.price)} للوحدة`:'بانتظار التسعير'):''}</small><div class="cart-variant-list">${items.map((item,i)=>`<div class="cart-variant-chip"><span>${esc(item.color||'بدون لون')} × ${new Intl.NumberFormat('ar-SA').format(item.qty)}<small>${Number(item.price)>0?`${money(item.price)} / وحدة`:'بانتظار التسعير'}</small></span><div><button type="button" data-variant="${i}" data-action="minus" aria-label="تقليل ${esc(item.color||'الكمية')}">−</button><button type="button" data-variant="${i}" data-action="plus" aria-label="زيادة ${esc(item.color||'الكمية')}">+</button><button type="button" data-variant="${i}" data-action="remove" aria-label="حذف ${esc(item.color||'الصنف')}">×</button></div></div>`).join('')}</div></div><span class="cart-line-price">${groupUnpriced?'بانتظار التسعير':money(groupTotal)}</span>`;
      line.querySelectorAll('[data-action]').forEach(btn=>btn.addEventListener('click',()=>{const item=items[Number(btn.dataset.variant)],action=btn.dataset.action;if(action==='plus')item.qty++;if(action==='minus')item.qty=Math.max(1,item.qty-1);if(action==='remove')state.cart=state.cart.filter(x=>x!==item);saveCart();}));
      const img=line.querySelector('img');if(img)img.addEventListener('error',()=>handleImageError(img,first.image,140,62));$('cart-items').append(line);
    }
    $('cart-total').textContent=hasUnpriced?'الإجمالي النهائي بعد التسعير':money(total);
  }
  function openCart(){ $('drawer-backdrop').hidden=false;$('cart-drawer').classList.add('open');$('cart-drawer').setAttribute('aria-hidden','false');document.body.style.overflow='hidden'; }
  function closeCart(){ $('cart-drawer').classList.remove('open');$('cart-drawer').setAttribute('aria-hidden','true');$('drawer-backdrop').hidden=true;document.body.style.overflow=''; }
  function readCatalogCache(){try{const value=JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY)||'null');return value&&Array.isArray(value.products)?value:null;}catch{return null;}}
  function renderCategories(){const root=$('categories'),active=state.category;root.replaceChildren();for(const name of ['',...state.categories]){const b=document.createElement('button');b.className=`category-chip${name===active?' active':''}`;b.dataset.category=name;b.type='button';b.setAttribute('aria-pressed',String(name===active));b.textContent=name||'الكل';root.append(b);}root.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{state.category=b.dataset.category;root.querySelectorAll('button').forEach(x=>{const on=x===b;x.classList.toggle('active',on);x.setAttribute('aria-pressed',String(on));});loadProducts();}));}  function setCatalog(rows){state.catalog=rows;state.categories=[...new Set(rows.map(p=>String(p.category||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ar'));renderCategories();}
  function normalizeSearch(value){return String(value||'').toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f\u064B-\u065F\u0670]/g,'').trim();}
  function productMatches(p,term){if(!term)return true;const values=[p.type,p.product_code,p.company,p.category,...(p.models||[]),...(p.colors||[])].map(normalizeSearch);if(values.some(value=>value.includes(term)))return true;const compact=term.replace(/[\s\-_/]/g,'');return compact.length>0&&values.some(value=>value.replace(/[\s\-_/]/g,'').includes(compact));}
  function showCardImage(id,src,raw=''){if(!src)return;const currentCard=[...document.querySelectorAll('#product-grid .product-card[data-product-id]')].find(item=>item.dataset.productId===id);const imageBox=currentCard?.querySelector('.product-image');if(!imageBox)return;let img=imageBox.querySelector('img');if(!img){img=document.createElement('img');img.loading='lazy';img.decoding='async';img.alt=currentCard.querySelector('.product-title')?.textContent||'';imageBox.prepend(img);}imageBox.querySelectorAll('.image-placeholder').forEach(node=>node.remove());img.dataset.fallback='';img.onerror=()=>handleImageError(img,raw||src,480,68);img.src=src;}
  async function loadProductImage(card){
    const id=card.dataset.productId;if(!id||state.imagePending.has(id)||state.imageCache.has(id))return;state.imagePending.add(id);
    try{
      const cache=await imageCacheReady,cached=await cache?.get(id),item=state.catalog.find(p=>String(p.id)===id),hasImageMetadata=!!item&&Object.prototype.hasOwnProperty.call(item,'image');let raw=String(item?.image||''),sameSource=cached?.source===raw;
      if(cached?.blob&&(sameSource||!navigator.onLine)){const localUrl=URL.createObjectURL(cached.blob);state.imageCache.set(id,localUrl);showCardImage(id,localUrl);if((sameSource&&cache.isFresh(cached))||!navigator.onLine)return;}
      if(!navigator.onLine)return;
      // Older local catalog caches did not include the image URL; fetch it once for those entries.
      if(!hasImageMetadata){const {data,error}=await client.from('store_products').select('image').eq('id',id).maybeSingle();if(error)return;raw=String(data?.image||'');}
      if(!raw){state.imageCache.set(id,'');return;}
      const cacheable=await cache?.toThumbnail([imageUrl(raw,900,76),originalImageUrl(raw)],900,.76);
      if(cacheable){await cache.put(id,cacheable,raw);const localUrl=URL.createObjectURL(cacheable);state.imageCache.set(id,localUrl);showCardImage(id,localUrl,raw);}
      else{state.imageCache.set(id,raw);showCardImage(id,imageUrl(raw,480,68),raw);}
    }finally{state.imagePending.delete(id);}
  }
  function observeProductImages(){state.imageObserver?.disconnect();const cards=[...$('product-grid').querySelectorAll('.product-card[data-product-id]')].filter(card=>!state.imageCache.has(card.dataset.productId));if(!cards.length)return;if(!('IntersectionObserver'in window)){cards.slice(0,4).forEach(card=>loadProductImage(card));return;}state.imageObserver=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){state.imageObserver.unobserve(entry.target);loadProductImage(entry.target);}},{rootMargin:'100px'});cards.forEach(card=>state.imageObserver.observe(card));}
  async function refreshCatalog(){
    if(!client){setNotice('تعذّر تهيئة الاتصال. تحقق من إعدادات Supabase في config.js.');return;}
    if(!state.catalog.length)showLoading(true);
    const fetchRows=async withOrder=>{const rows=[];let start=0,batch=500;while(true){let query=client.from('store_products').select(`id,image,category,type,company,product_code,price,quantity,models,colors,created_at${withOrder?',sort_order':''}`).eq('is_active',true);if(withOrder)query=query.order('sort_order',{ascending:true,nullsFirst:false});query=query.order('created_at',{ascending:false}).order('id',{ascending:true}).range(start,start+batch-1);const {data,error}=await query;if(error)return{rows,error};const page=data||[];rows.push(...page);if(page.length<batch)break;start+=page.length;}return{rows,error:null};};
    try{let result=await fetchRows(true),orderUnavailable=false;if(result.error&&/sort_order/i.test(result.error.message||'')){result=await fetchRows(false);orderUnavailable=!result.error;}if(result.error){showLoading(false);if(!state.catalog.length)setNotice(`تعذّر تحميل المنتجات من قاعدة البيانات. ${result.error.message}`);return;}const previousImages=new Map(state.catalog.map(p=>[String(p.id),String(p.image||'')]));for(const row of result.rows){const id=String(row.id);if(previousImages.has(id)&&previousImages.get(id)!==String(row.image||'')){const oldUrl=state.imageCache.get(id);if(oldUrl?.startsWith('blob:'))URL.revokeObjectURL(oldUrl);state.imageCache.delete(id);}}setCatalog(result.rows);try{localStorage.setItem(CATALOG_CACHE_KEY,JSON.stringify({savedAt:Date.now(),products:result.rows}));}catch{}loadProducts();setNotice(orderUnavailable?'تم تحميل المنتجات. لتفعيل ترتيبها يدويًا، شغّل ملف sql/product-category-order.sql في قاعدة المتجر.':'');preloadCatalogImagesInBackground();}catch(error){showLoading(false);if(!state.catalog.length)setNotice(`تعذّر تحميل المنتجات. تحقق من اتصال الإنترنت ثم أعد المحاولة. ${error.message||''}`);}
  }  function loadProducts(append=false){
    if(append&&state.busy)return;if(!append)state.offset=0;showLoading(false);setNotice('');const term=normalizeSearch(state.term);let matches=state.catalog.filter(p=>(!state.category||String(p.category||'').trim()===state.category)&&productMatches(p,term));
    if($('sort').value==='price-low')matches.sort((a,b)=>(Number(a.price)||Infinity)-(Number(b.price)||Infinity));else if($('sort').value==='price-high')matches.sort((a,b)=>(Number(b.price)||0)-(Number(a.price)||0));
    const rows=matches.slice(state.offset,state.offset+PAGE);state.products=append?state.products.concat(rows):rows;state.offset+=rows.length;state.hasMore=state.offset<matches.length;renderProducts();
  }
  async function sendWhatsAppOrder(event){
    event.preventDefault();const form=event.currentTarget,error=$('checkout-error'),submit=$('submit-order');error.hidden=true;if(!state.cart.length){error.textContent='السلة فارغة. أضف منتجًا واحدًا على الأقل.';error.hidden=false;return;}if(!form.reportValidity())return;
    let number=String(cfg.contactPhone||'').replace(/\D/g,'');if(number.startsWith('00'))number=number.slice(2);if(number.startsWith('0'))number=number.slice(1);if(/^5\d{8}$/.test(number))number=`966${number}`;if(number.length<8){error.textContent='رقم واتساب الشركة غير مضبوط في إعدادات المتجر.';error.hidden=false;return;}if(!client){error.textContent='تعذّر الاتصال بالنظام؛ لم يُحفظ الطلب ولم تُفتح رسالة واتساب.';error.hidden=false;return;}
    const data=new FormData(form),shopName=String(data.get('shopName')||'').trim(),phone=String(data.get('phone')||'').trim(),locationText=String(data.get('location')||'').trim(),notes=String(data.get('notes')||'').trim(),itemsPayload=state.cart.map(x=>({product_id:x.id,model:x.model||null,color:x.color||null,quantity:Number(x.qty)})),fingerprint=JSON.stringify({shopName,phone,locationText,notes,items:itemsPayload}),saved=JSON.parse(localStorage.getItem('store-whatsapp-order-session')||'null'),requestKey=saved?.fingerprint===fingerprint?saved.key:crypto.randomUUID();localStorage.setItem('store-whatsapp-order-session',JSON.stringify({fingerprint,key:requestKey}));
    const popup=window.open('about:blank','_blank');if(!popup){error.textContent='اسمح بفتح نافذة جديدة للانتقال إلى واتساب، ثم أعد المحاولة.';error.hidden=false;return;}
    submit.disabled=true;submit.textContent='جارٍ حفظ الطلب...';const {data:result,error:rpcError}=await client.rpc('submit_store_whatsapp_order',{p_customer_name:shopName||'غير محدد',p_customer_phone:phone,p_customer_location:locationText||'غير محدد',p_notes:notes||null,p_items:itemsPayload,p_request_key:requestKey});submit.disabled=false;submit.innerHTML='متابعة إلى واتساب <span>←</span>';
    if(rpcError){popup.close();error.textContent=rpcError.message.includes('Could not find the function')?'حفظ طلبات واتساب غير مفعّل بعد. شغّل ملف sql/whatsapp-orders-channel.sql في Supabase ثم أعد المحاولة.':`لم يُحفظ الطلب: ${rpcError.message}`;error.hidden=false;return;}
    const orderNumber=typeof result==='object'?(result.order_number??result.order_id??result.id??''):result,groups=new Map(),fmt=n=>new Intl.NumberFormat('ar-SA').format(n);for(const item of state.cart){const code=String(item.code||'').trim(),key=code.toLocaleLowerCase();if(!groups.has(key))groups.set(key,{code,variants:[]});groups.get(key).variants.push(item);}const items=[...groups.values()].flatMap(group=>[`${group.code?`*الكود: ${group.code}*`:'*كود المنتج: —*'}`,...group.variants.map(item=>{const details=[item.model?`الموديل: ${item.model}`:'',item.color?`اللون: ${item.color}`:''].filter(Boolean).join(' | ');return `• ${details||'بدون موديل أو لون'} | الكمية: ${fmt(Number(item.qty)||0)}`;})]);
    const customerLines=['*معلومات العميل*',...(shopName?[`اسم المحل: ${shopName}`]:[]),`رقم الجوال: ${phone}`,...(locationText?[`الموقع: ${locationText}`]:[]),...(notes?[`ملاحظات: ${notes}`]:[])];const message=[...customerLines,'━━━━━━━━━━━━━━━━','*المنتجات*',...items].join('\n');
    if(popup.closed){$('checkout-dialog').close();toast(`تم حفظ الطلب رقم ${orderNumber}، لكن لم تفتح نافذة واتساب.`);return;}popup.location.href=`https://wa.me/${number}?text=${encodeURIComponent(message)}`;state.cart=[];localStorage.removeItem('store-cart-v2');localStorage.removeItem('store-whatsapp-order-session');saveCart();form.reset();$('checkout-dialog').close();closeCart();toast(`تم حفظ الطلب رقم ${orderNumber} وفتح واتساب لإرساله.`);
  }
  async function submitOrder(event){
    event.preventDefault();const form=event.currentTarget,submit=$('submit-order'),error=$('checkout-error');error.hidden=true;
    if(!state.cart.length){error.textContent='السلة فارغة. أضف منتجًا واحدًا على الأقل.';error.hidden=false;return;}
    if(!form.reportValidity())return;
    if(!client){error.textContent='تعذّر الاتصال. لم يتم إرسال الطلب، وسلتك محفوظة.';error.hidden=false;return;}
    submit.disabled=true;submit.textContent='جارٍ إرسال الطلب...';
    const data=new FormData(form),key=localStorage.getItem('store-order-key')||crypto.randomUUID();localStorage.setItem('store-order-key',key);
    const shopName=String(data.get('shopName')||'').trim(),phone=String(data.get('phone')||'').trim(),locationText=String(data.get('location')||'').trim();const payload={p_customer_name:shopName||'غير محدد',p_customer_phone:phone,p_customer_location:locationText||'غير محدد',p_notes:String(data.get('notes')||'').trim()||null,p_items:state.cart.map(x=>({product_id:x.id,model:x.model||null,color:x.color||null,quantity:Number(x.qty)})),p_request_key:key};
    const {data:result,error:rpcError}=await client.rpc('submit_store_order',payload);
    submit.disabled=false;submit.innerHTML='إرسال الطلب <span>←</span>';
    if(rpcError){error.textContent=rpcError.message.includes('Could not find the function')?'خدمة إرسال الطلب لم تُفعّل بعد. اطلب من مسؤول قاعدة البيانات تطبيق ملف sql/wholesale-orders.sql.':`تعذّر حفظ الطلب: ${rpcError.message}`;error.hidden=false;return;}
    const orderId=typeof result==='object'?(result.order_number??result.order_id??result.id??result):result;
    state.cart=[];localStorage.removeItem('store-cart-v2');localStorage.removeItem('store-order-key');saveCart();form.reset();$('checkout-dialog').close();closeCart();$('success-order-number').textContent=`${orderId}`;$('success-dialog').showModal();
  }
  function init(){
    $('year').textContent=new Date().getFullYear();$('company-name').textContent=cfg.companyName||'Wesam Smart';$('footer-company').textContent=cfg.companyName||'Wesam Smart';
    $('show-order-instructions').addEventListener('click',()=>{if(window.startStoreOrderTutorial)window.startStoreOrderTutorial();else window.location.hash='catalog';});
    if(cfg.contactPhone){const contactNumber=String(cfg.contactPhone).replace(/\D/g,'');$('contact-link').href=`https://wa.me/${contactNumber}`;$('contact-link').target='_blank';$('contact-link').rel='noopener noreferrer';$('contact-button').href=`https://wa.me/${contactNumber}`;$('contact-button').target='_blank';$('contact-button').rel='noopener noreferrer';}else{$('contact-link').hidden=true;$('contact-button').hidden=true;}
    $('open-cart').addEventListener('click',openCart);$('close-cart').addEventListener('click',closeCart);$('drawer-backdrop').addEventListener('click',closeCart);$('browse-products').addEventListener('click',()=>{closeCart();$('catalog').scrollIntoView({behavior:'smooth'});});
    $('checkout-button').addEventListener('click',()=>{checkoutChannel='site';$('submit-order').innerHTML='إرسال الطلب <span>←</span>';$('checkout-dialog').querySelector('.dialog-head p').textContent='أدخل معلوماتك ليتواصل معك فريقنا لتأكيد الطلب.';closeCart();$('checkout-dialog').showModal();});$('whatsapp-order-button').addEventListener('click',()=>{checkoutChannel='whatsapp';$('submit-order').innerHTML='متابعة إلى واتساب <span>←</span>';$('checkout-dialog').querySelector('.dialog-head p').textContent='أدخل بيانات المحل، وسنفتح واتساب برسالة جاهزة بتفاصيل الطلب.';closeCart();$('checkout-dialog').showModal();});$('close-checkout').addEventListener('click',()=>$('checkout-dialog').close());$('checkout-form').addEventListener('submit',event=>checkoutChannel==='whatsapp'?sendWhatsAppOrder(event):submitOrder(event));$('success-done').addEventListener('click',()=>$('success-dialog').close());
    let timer; $('search').addEventListener('input',e=>{clearTimeout(timer);state.term=e.target.value;timer=setTimeout(()=>loadProducts(),50);});$('sort').addEventListener('change',()=>loadProducts());$('load-more').addEventListener('click',()=>loadProducts(true));
    renderCart();const cached=readCatalogCache();if(cached&&Array.isArray(cached.products)){setCatalog(cached.products);loadProducts();}if(!client){setNotice('أضف إعدادات Supabase صالحة في config.js لعرض المنتجات.');return;}startVisitorTracking();refreshCatalog();window.addEventListener('online',()=>{preloadCatalogImagesInBackground();});if(new URLSearchParams(location.search).get('cart')==='1')openCart();
  }
  init();
})();
