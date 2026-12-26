export function estimateDocumentSkew(data: Uint8ClampedArray,width:number,height:number): number{
  const xs:number[]=[],ys:number[]=[];
  for(let y=Math.round(height*.08);y<height*.88;y++)for(let x=Math.round(width*.10);x<width*.96;x++){
    const at=(y*width+x)*4;
    if((data[at]*54+data[at+1]*183+data[at+2]*19)/256<120){xs.push(x-width/2);ys.push(y);}
  }
  if(xs.length<120||xs.length>width*height*.45)return 0;
  const histogram=new Uint32Array(height+2*width);
  let best=0,angle=0,zero=0;
  for(let step=-12;step<=12;step++){
    histogram.fill(0);
    const slope=Math.tan(step*.25*Math.PI/180);
    for(let i=0;i<xs.length;i++)histogram[Math.round(ys[i]-slope*xs[i])+width]++;
    let score=0;for(const count of histogram)score+=count*count;
    if(step===0)zero=score;
    if(score>best){best=score;angle=step*.25;}
  }
  return Math.abs(angle)<3&&best>zero*1.035?angle:0;
}
