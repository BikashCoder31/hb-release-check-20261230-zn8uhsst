import {sellerRegistrationScopeFixture} from './seller-registration-scope-fixture';

/** Genuine government ID upload in an isolated owned application; no approval/activation. */
export async function sellerDocumentScopeFixture(){
 const f=await sellerRegistrationScopeFixture();try{
  f.select('registration-b');const {PDFDocument}=await import('pdf-lib');const pdf=await PDFDocument.create();pdf.addPage([300,400]).drawText('Synthetic owned identity evidence');const bytes=await pdf.save({useObjectStreams:false});
  const document=f.sqlite.prepare("SELECT d.id,d.seller_id AS sellerId FROM seller_documents d JOIN seller_profiles p ON p.id=d.seller_id WHERE p.user_id='registration-b' AND d.kind='representative_identity'").get()!;
  const correction=()=>{const data=new FormData();data.set('commandId',crypto.randomUUID());data.set('document',new File([new Uint8Array(bytes)],'synthetic-correction.pdf',{type:'application/pdf'}));return data;};
  return{...f,document:{id:String(document.id),sellerId:String(document.sellerId)},correction};
 }catch(error){f.dispose();throw error;}
}
