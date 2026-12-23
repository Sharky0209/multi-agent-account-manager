// Keep the original command handlers and confirmation flow. A closed menu
// lives outside the page, so its destructive action cannot receive a stray tap.
function sheet(shell: HTMLElement, title:string, closeLabel:string){
  const dialog=document.createElement("dialog");
  dialog.className="neo-actions";
  dialog.setAttribute("aria-label",title);
  const head=document.createElement("header");
  const label=document.createElement("strong");
  label.textContent=title;
  const close=document.createElement("button");
  close.type="button";
  close.setAttribute("aria-label",closeLabel);
  close.textContent="×";
  close.autofocus=true;
  close.onclick=()=>dialog.close();
  head.append(label,close);
  dialog.append(head);
  dialog.onclick=e=>{
    if(e.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
  };
  dialog.onclose=()=>dialog.remove();
  shell.append(dialog);
  return dialog;
}

export function setupAccountMenus(shell:HTMLElement,labels:{more:string;close:string;remove:string}){
  for(const pin of shell.querySelectorAll<HTMLButtonElement>(".wx-mob-chat-row .wx-pin-btn:is(:not(.pinned),:has(+ .wx-mob-del-btn))")){
    const remove=pin.parentElement?.querySelector<HTMLButtonElement>(".wx-mob-del-btn");
    if(remove){
      remove.remove();
      remove.className="danger";
      remove.textContent=labels.remove;
      remove.addEventListener("click",()=>remove.closest("dialog")?.close(),true);
    }
    pin.setAttribute("aria-label",labels.more);
    pin.textContent="···";
    pin.addEventListener("click",event=>{
      event.stopImmediatePropagation();
      const title=pin.closest(".wx-mob-chat-row")?.querySelector(".wx-chat-name")?.textContent||labels.more;
      const dialog=sheet(shell,title,labels.close);
      const option=document.createElement("button");
      option.type="button";
      option.textContent=pin.title;
      option.onclick=()=>{
        dialog.close();
        if(pin.isConnected)pin.dispatchEvent(new CustomEvent("pin-confirmed"));
      };
      dialog.append(option);
      if(remove)dialog.append(remove);
      dialog.showModal();
    },true);
  }
  for(const ops of shell.querySelectorAll<HTMLElement>(".qq-section .account-row .row-ops,.qq-group-item .row-ops,.tidal-dashboard .dash-ops-cell")){
    const dash=ops.classList.contains("dash-ops-cell");
    const row=ops.closest(dash?"tr":".account-row,.qq-group-item");
    const anchor=ops;
    if(!anchor||anchor.querySelector(".neo-more"))continue;
    const actions=Array.from(ops.querySelectorAll<HTMLButtonElement>("button:not(.lightweight-toggle-btn,.mob-drag-handle,[data-dash-switch-uuid])"));
    if(!actions.length)continue;
    const name=row?.querySelector(dash?".dash-acc-cell span:last-child":".account-alias")?.textContent?.trim()||labels.more;
    const more=document.createElement("button");
    more.type="button";
    more.className="neo-more";
    more.textContent="···";
    more.setAttribute("aria-label",labels.more+" · "+name);
    more.setAttribute("aria-haspopup","dialog");
    const list=document.createElement("div");
    for(const action of actions){
      if(action.matches(".reorder-btn"))action.textContent=action.dataset.moveDir==="up"?"↑":"↓";
      const caption=action.hasAttribute("data-remove-uuid")?labels.remove:
        action.title||action.getAttribute("aria-label")||action.textContent||"";
      const span=document.createElement("span");
      span.textContent=caption;
      action.append(span);
      if(action.hasAttribute("data-copy-cookie-uuid")) {
        new MutationObserver(()=>{span.textContent=action.dataset.copyLabel||caption})
          .observe(action,{attributes:true,attributeFilter:["data-copy-label"]});
      }
      action.addEventListener("click",()=>{
        if(!action.hasAttribute("data-copy-cookie-uuid"))action.closest("dialog")?.close();
      },true);
      list.append(action);
    }
    ops.querySelector(".reorder-stack")?.remove();
    anchor.insertBefore(more,anchor.querySelector(".mob-drag-handle"));
    more.onclick=e=>{
      e.stopPropagation();
      const dialog=sheet(shell,name,labels.close);
      dialog.append(list);
      dialog.showModal();
    };
  }
}

export function confirmTask(shell:HTMLElement,title:string,cancel:string,remove:string,accept:()=>void){
  const dialog=sheet(shell,title,cancel);
  const back=document.createElement("button");
  const ok=document.createElement("button");
  back.type=ok.type="button";
  back.textContent=cancel;
  ok.textContent=remove;
  ok.className="danger";
  back.onclick=()=>dialog.close();
  ok.onclick=()=>{ok.disabled=true;dialog.close();accept()};
  dialog.append(ok,back);
  dialog.showModal();
}
