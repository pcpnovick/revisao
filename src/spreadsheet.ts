export interface WorkbookSheet {
 name:string;
 rows:(string|number)[][];
}

export async function saveWorkbook(name:string,sheets:WorkbookSheet[]){
 const {default:writeXlsxFile}=await import('write-excel-file/browser');
 await writeXlsxFile(sheets.map(sheet=>({
  sheet:sheet.name,
  stickyRowsCount:1,
  columns:(sheet.rows[0]??[]).map((_,index)=>({width:index===0?29:22})),
  data:sheet.rows.map((row,index)=>index===0
    ?row.map(value=>({value,fontWeight:'bold' as const,backgroundColor:'#E2F0EA',color:'#12665B'}))
    :row),
 }))).toFile(name);
}
