# AskMe CLI

AskMe CLI เป็นผู้ช่วยเขียนโค้ดในเทอร์มินัลที่เลือก API และโมเดลได้ ใช้ Node.js 22 ขึ้นไปและไม่มี npm dependencies หน้าจอเริ่มต้นใช้ตัวอักษรจากโลโก้บริษัท [AskMe Solutions & Consultants](https://www.askme.co.th/)

## ติดตั้งจาก GitHub Release

ผู้ใช้ Windows ที่มี Node.js LTS เวอร์ชัน 22 ขึ้นไปสามารถติดตั้ง AskMe CLI ด้วย npm โดยตรง [ดาวน์โหลด Node.js](https://nodejs.org/en/download)

```powershell
npm.cmd install -g https://github.com/bfirstkok/AskMe-Cli/releases/download/v0.1.0/askme-cli-0.1.0.tgz
```

ตั้งค่า Gateway หนึ่งครั้ง ตัวอย่างนี้ใช้ `myai.askme.co.th` เปลี่ยนโฮสต์และโมเดลตามสิทธิ์ของบัญชีคุณ

```powershell
askme-cli config init --base-url "https://myai.askme.co.th/api/v1/proxy/openai/v1" --model "gpt-6.1-sol" --wire-api responses
askme-cli
```

เปิด `askme-cli` จากโฟลเดอร์โปรเจกต์ที่ต้องการทำงาน แล้วกรอก API key ของบัญชีตัวเองเมื่อ CLI ถาม

## เริ่มใช้งานจากไฟล์ ZIP

1. ติดตั้ง Node.js LTS เวอร์ชัน 22 ขึ้นไปบน Windows [ดาวน์โหลด Node.js](https://nodejs.org/en/download)
2. แตก ZIP แล้วเปิด PowerShell ในโฟลเดอร์ที่มีไฟล์ `askme-cli.cmd`
3. ตั้ง Gateway หนึ่งครั้ง ตัวอย่างนี้ใช้ Gateway `myai.askme.co.th` หากองค์กรของคุณใช้โดเมนอื่น ให้เปลี่ยนเฉพาะชื่อโฮสต์และเลือกโมเดลที่บัญชีมีสิทธิ์

```powershell
.\askme-cli.cmd config init --base-url "https://myai.askme.co.th/api/v1/proxy/openai/v1" --model "gpt-6.1-sol" --wire-api responses
.\askme-cli.cmd --cwd "D:\path\to\project"
```

กรอก API key ของบัญชีตัวเองเมื่อ CLI ขอคีย์ครั้งแรก สร้างคีย์ได้จาก **Settings → API Keys** ใน AskMe Gateway หลังจากนั้น Windows จะจำคีย์ไว้ให้สำหรับ Gateway เดิม [คู่มือ AskMe AI Gateway](https://www.askme.co.th/wp-content/uploads/2026/10/AskMe-AI-Gateway-API-Integration-Guide.pdf)

ถ้าต้องการพิมพ์ `askme-cli` จากโฟลเดอร์อื่น ให้ติดตั้งจากโฟลเดอร์ที่แตก ZIP ด้วย `npm.cmd install --global --install-links .` โฟลเดอร์ที่ได้จาก `npm.cmd prefix -g` ต้องอยู่ใน PATH ของ Windows [ตำแหน่งคำสั่ง npm บน Windows](https://docs.npmjs.com/cli/v11/configuring-npm/folders/#executables)

## การตั้งค่า

```powershell
askme-cli
```

ครั้งแรกให้วางคีย์ที่ `API key (input hidden):` แล้วกด Enter บน Windows โปรแกรมจะเก็บคีย์แบบเข้ารหัสด้วย DPAPI ของบัญชี Windows ปัจจุบัน และใช้คีย์เดิมเมื่อเปิดครั้งถัดไปสำหรับ Gateway เดิม [การป้องกันข้อมูลด้วย DPAPI](https://learn.microsoft.com/en-us/dotnet/standard/security/how-to-use-data-protection)

- `askme-cli login` กรอกคีย์เพื่อแทนคีย์ที่จำไว้
- `askme-cli logout` ลบคีย์ที่จำไว้บนเครื่องนี้
- `askme-cli check` ทดสอบการเชื่อมต่อและการเรียกเครื่องมือ

ใช้ `--wire-api chat-completions` สำหรับผู้ให้บริการที่ใช้ Chat Completions หรือ `--wire-api responses` สำหรับ Responses API ตามตัวอย่างของ AskMe Gateway [คู่มือการเชื่อมต่อ AskMe](https://www.askme.co.th/wp-content/uploads/2026/10/AskMe-AI-Gateway-Integration-with-ChatGPT.pdf)

ดูตำแหน่งไฟล์ตั้งค่าด้วย `askme-cli config path` ใช้ `--config FILE` หรือ `ASKME_CLI_CONFIG` เพื่อเลือกไฟล์เอง ตามค่าเริ่มต้น CLI ใช้ `$HOME\.askme-cli\config.json` แล้วจึงค้นหาไฟล์ Codework เดิมและ `askme-cli.local.json` ตามลำดับ

ถ้ากำหนด `ASKME_CLI_API_KEY` ใน environment ค่านั้นจะมีลำดับก่อนคีย์ที่จำไว้ ใช้ `--key-env NAME` เพื่อระบุชื่อตัวแปรอื่น หรือ `--no-auth` สำหรับ API ที่ไม่ต้องใช้คีย์ เปิดไฟล์ JSON เพื่อแก้การตั้งค่าภายหลัง ใช้ `max_steps` กำหนดจำนวนรอบเครื่องมือต่อคำขอ และ `timeout_ms` กำหนดเวลารอ API ต่อครั้ง

## ใช้กับโปรเจกต์

หน้าจอแชตแสดงโมเดลที่ใช้อยู่และจำนวนโทเคนสะสมที่ API รายงาน หาก API ส่งข้อมูลการใช้งานมาไม่ครบ ตัวเลขที่มีจะขึ้นต้นด้วย `≥` และ `—` หมายถึงไม่มีตัวเลขจาก API เส้นทาง Chat API ของ AskMe รายงานเครดิตที่ใช้ ซึ่ง CLI แสดงแยกจากจำนวนโทเคน [AskMe Gateway Swagger](https://myai.askme.co.th/swagger/)

```powershell
askme-cli
askme-cli --cwd "D:\path\to\project"
askme-cli run --cwd "D:\path\to\project" "แก้บั๊กแล้วรันเทสต์ที่เกี่ยวข้อง"
askme-cli run --cwd "D:\path\to\project" --read-only "อธิบายว่าโปรเจกต์นี้ทำงานอย่างไร"
```

ถ้าเปิด CLI จาก ZIP โดยตรง ให้ใช้ `.\askme-cli.cmd` แทน `askme-cli` ในตัวอย่าง

- พิมพ์ในกรอบ **AskMe · Message** กด Enter เพื่อส่ง หรือ Ctrl+O เพื่อขึ้นบรรทัดใหม่ พิมพ์ `/` เพื่อเปิดเมนูคำสั่ง ใช้ลูกศรเลือกแล้วกด Enter หรือกด Tab เพื่อเติมชื่อคำสั่ง
- ระหว่างทำงาน แถบกิจกรรมแสดงขั้นตอนและเวลาที่ใช้ คำตอบจะแสดงทยอยเมื่อ API ส่งข้อมูลแบบสตรีม กด Esc เพื่อขอหยุดงานที่กำลังทำ
- `/model` เปิดรายการโมเดลตามสิทธิ์ของบัญชีจาก API ค้นหาจากชื่อหรือหมวด เช่น Claude หรือ Perplexity แล้วพิมพ์หมายเลขจากรายการ ใช้ `:next` และ `:prev` เพื่อเปลี่ยนหน้า หรือใช้ `/model <id>` เพื่อเลือกโดยตรง ส่วน `/models` แสดงรายการทั้งหมดแยกตามหมวด
- การเปลี่ยนโมเดลมีผลในรอบที่เปิด CLI โดยเก็บข้อความสนทนาล่าสุดไว้ โมเดลที่ API ระบุว่าไม่รองรับเครื่องมือจะใช้สำหรับแชตข้อความ
- คำสั่งอื่น ได้แก่ `/status` ดูสถานะและการใช้โทเคน, `/permissions` ตั้งโหมดอนุมัติ, `/diff` ดูการเปลี่ยนแปลงของ Git, `/review` ตรวจโค้ดแบบอ่านอย่างเดียว, `/new` เปิดบทสนทนาใหม่ และ `/exit` ออกจากโปรแกรม
- AskMe CLI แสดงเนื้อหาที่จะเปลี่ยนหรือคำสั่งที่จะรันก่อนให้คุณอนุมัติแต่ละครั้ง การเรียกแบบไม่มีเทอร์มินัลใช้โหมดอ่านอย่างเดียว
- เครื่องมืออ่านไฟล์เข้าถึงไฟล์ UTF-8 ภายในโปรเจกต์และข้าม symlink, junction และไฟล์อย่าง `.env` คำสั่งที่อนุมัติจะรันด้วยสิทธิ์ของบัญชีคุณ โดยใช้ PowerShell บน Windows และ `sh` บนแพลตฟอร์มอื่น
- API ที่ตั้งค่าไว้จะได้รับ prompt และผลของเครื่องมือที่ใช้ระหว่างงาน เช่น เนื้อหาไฟล์หรือผลคำสั่ง

ในซอร์สโปรเจกต์ รันเทสต์ด้วย `npm test` เทสต์ใช้ API จำลองในเครื่อง
