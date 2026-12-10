import {Bar,BarChart,CartesianGrid,Legend,Line,ComposedChart,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';

export function ProductionChart({rows}:{rows:{day:string;meters:number;second_meters:number|null}[]}){
 return <div className="chart" role="img" aria-label="Gráfico de metros revisados e metros de segunda qualidade por dia">
  <ResponsiveContainer width="100%" height={240}>
   <BarChart data={rows} margin={{top:12,right:15,bottom:8,left:0}}>
    <CartesianGrid stroke="#dde5e1" vertical={false}/>
    <XAxis dataKey="day" tickFormatter={(day:string)=>day.split('-').slice(1).reverse().join('/')}/>
    <YAxis width={55} unit=" m"/>
    <Tooltip labelFormatter={day=>String(day).split('-').reverse().join('/')}/>
    <Legend/>
    <Bar dataKey="meters" name="Realizado" fill="#12665b" radius={[4,4,0,0]}/>
    <Bar dataKey="second_meters" name="Segunda qualidade" fill="#b25826" radius={[4,4,0,0]}/>
   </BarChart>
  </ResponsiveContainer>
 </div>;
}

export function PauseChart({rows}:{rows:{reason:string;seconds:number}[]}){
 const total=rows.reduce((sum,row)=>sum+Number(row.seconds),0);
 let cumulative=0;
 const data=rows.map(row=>{
  cumulative+=Number(row.seconds);
  return {...row,hours:Number((row.seconds/3600).toFixed(2)),share:total?Number((cumulative/total*100).toFixed(1)):0};
 });
 return <div className="chart" role="img" aria-label="Pareto de horas de espera das peças por motivo">
  <ResponsiveContainer width="100%" height={260}>
   <ComposedChart data={data} margin={{top:12,right:5,bottom:32,left:0}}>
    <CartesianGrid stroke="#dde5e1" vertical={false}/>
    <XAxis dataKey="reason" interval="preserveStartEnd" tickFormatter={(value:string)=>value.length>19?value.slice(0,17)+'…':value}/>
    <YAxis yAxisId="hours" width={52} unit=" h"/>
    <YAxis yAxisId="percent" orientation="right" unit="%" domain={[0,100]} width={52}/>
    <Tooltip/><Legend/>
    <Bar yAxisId="hours" dataKey="hours" name="Horas de espera" fill="#12665b" radius={[4,4,0,0]}/>
    <Line yAxisId="percent" dataKey="share" name="% acumulado" stroke="#b25826" strokeWidth={2}/>
   </ComposedChart>
  </ResponsiveContainer>
 </div>;
}
