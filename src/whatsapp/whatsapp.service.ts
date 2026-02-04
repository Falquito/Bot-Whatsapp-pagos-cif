import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
} from '@whiskeysockets/baileys';
import * as qrcode from 'qrcode-terminal';
import { writeFile, mkdir, unlink } from 'fs/promises'; // <--- Agregamos unlink para borrar el reporte temp
import { join } from 'path';
import * as ExcelJS from 'exceljs'; // <--- IMPORTANTE: La librería de Excel
import { Payment } from 'src/entities/payment.entity';
import { User } from 'src/entities/user.entity';

@Injectable()
export class WhatsappService implements OnModuleInit {
  private socket: any;
  private readonly logger = new Logger(WhatsappService.name);

  constructor(
    @InjectRepository(Payment)
    private paymentRepo: Repository<Payment>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) { }

  async onModuleInit() {
    await this.connectToWhatsapp();
  }

  async connectToWhatsapp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    const { version } = await fetchLatestBaileysVersion();

    this.socket = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
    });

    this.socket.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        this.logger.log('Escanea este QR con tu celular:');
        qrcode.generate(qr, { small: true });
      }

      if (connection === 'close') {
        const shouldReconnect =
          (lastDisconnect?.error as any)?.output?.statusCode !==
          DisconnectReason.loggedOut;

        this.logger.error(`Conexión cerrada. Reconectando: ${shouldReconnect}`);

        if (shouldReconnect) {
          this.connectToWhatsapp();
        }
      } else if (connection === 'open') {
        this.logger.log('¡Bot conectado exitosamente!');
      }
    });

    this.socket.ev.on('creds.update', saveCreds);

    this.socket.ev.on('messages.upsert', async (m) => {
      const msg = m.messages[0];
      if (!msg.message) return;

      const remoteJid = msg.key.remoteJid;
      const pushName = msg.pushName || 'Sin Nombre';

      const imageMessage = msg.message.imageMessage;
      const textMessage =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        imageMessage?.caption ||
        '';

      await this.handleCommands(remoteJid, pushName, textMessage, msg);
    });
  }

  async handleCommands(jid: string, senderName: string, text: string, fullMessage: any) {
    const cleanText = text.trim();
    const args = cleanText.split(' ');
    const command = args[0].toLowerCase();

    // TU NUMERO DE ADMIN
    const MY_ADMIN_NUMBER = '5493875043021@s.whatsapp.net';

    // Limpieza de IDs
    let senderNumber = jid.split(':')[0].split('@')[0];
    const senderJid = senderNumber + '@s.whatsapp.net';
    const adminNumberClean = MY_ADMIN_NUMBER.split('@')[0];

    // MAPEO DE USUARIOS (Corrección LID)
    if (senderNumber === '93127792677049') {
      this.logger.log('Detectado LID de amiga, cambiando a número real...');
      senderNumber = '5493875795031';
    }

    // --- COMANDO 1: AGREGAR COMPAÑERO ---
    if (command === '!alta' && senderNumber === adminNumberClean) {
      const newNumber = args[1];
      const newName = args.slice(2).join(' ');

      if (!newNumber || !newName) {
        await this.sendMessage(jid, '❌ Uso: !alta [numero] [nombre]');
        return;
      }

      try {
        const newUser = this.userRepo.create({
          phoneNumber: newNumber + '@s.whatsapp.net',
          name: newName,
        });
        await this.userRepo.save(newUser);
        await this.sendMessage(jid, `✅ Usuario ${newName} agregado correctamente.`);
      } catch (error) {
        this.logger.error(error);
        await this.sendMessage(jid, '❌ Error: Ese número ya existe o algo falló.');
      }
    }

    // --- COMANDO 2: COBRAR A TODOS ---
    if (command === '!cobrar' && senderNumber === adminNumberClean) {
      const amount = args[1];
      const reason = args.slice(2).join(' ') || 'Gastos varios';

      if (!amount) {
        await this.sendMessage(jid, '❌ Uso: !cobrar [monto] [motivo]');
        return;
      }

      const users = await this.userRepo.find();

      if (users.length === 0) {
        await this.sendMessage(jid, '⚠️ No hay compañeros registrados. Usa !alta primero.');
        return;
      }

      await this.sendMessage(jid, `🚀 Iniciando cobro de $${amount} a ${users.length} compañeros...`);

      for (const user of users) {
        const newPayment = this.paymentRepo.create({
          phoneNumber: user.phoneNumber,
          senderName: user.name,
          amount: parseFloat(amount),
          user: user,
          estadoPago: false,
          description: reason,
        });
        await this.paymentRepo.save(newPayment);

        const message = `👋 Hola ${user.name}!\n\nSe está juntando *$${amount}* para: *${reason}*.\n\nPor favor envía tu comprobante respondiendo (con o sin foto):\n*!pago ${amount}*`;

        await this.sendMessage(user.phoneNumber, message);
        this.logger.log(`Deuda generada para ${user.name}`);

        await new Promise((resolve) => setTimeout(resolve, 2000));
      }

      await this.sendMessage(jid, '✅ Difusión y registro de deuda terminados.');
    }

    // --- COMANDO 3: RECORDAR A MOROSOS ---
    if (command === '!recordar' && senderNumber === adminNumberClean) {
      const deudas = await this.paymentRepo.find({
        where: { estadoPago: false },
        relations: ['user'],
      });

      if (deudas.length === 0) {
        await this.sendMessage(jid, '✅ ¡Nadie debe nada! Todos están al día.');
        return;
      }

      await this.sendMessage(jid, `⏳ Enviando recordatorio a ${deudas.length} deudores...`);

      for (const deuda of deudas) {
        if (!deuda.user) continue;

        const mensaje = `⚠️ *Recordatorio de Pago*\n\nHola ${deuda.user.name}, tienes un pago pendiente de:\n💰 *$${deuda.amount}*\n📝 Motivo: ${deuda.description || 'Varios'}\n\nPor favor envía tu comprobante respondiendo con: *!pago ${deuda.amount}*`;

        await this.sendMessage(deuda.user.phoneNumber, mensaje);
        this.logger.log(`Recordatorio enviado a ${deuda.user.name}`);

        await new Promise((resolve) => setTimeout(resolve, 2000));
      }

      await this.sendMessage(jid, '✅ Recordatorios enviados.');
    }

    // --- COMANDO 4: REPORTE EN EXCEL (NUEVO) ---
    // --- COMANDO 4: REPORTE EN EXCEL ---
    if (command === '!reporte' && senderNumber === adminNumberClean) {
      await this.sendMessage(jid, '📊 Generando reporte, espera unos segundos...');

      try {
        const pagos = await this.paymentRepo.find({
          relations: ['user'],
          order: { createdAt: 'DESC' },
        });

        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('Reporte de Pagos');

        sheet.columns = [
          { header: 'ID', key: 'id', width: 10 },
          { header: 'Fecha', key: 'fecha', width: 20 },
          { header: 'Nombre', key: 'nombre', width: 25 },
          { header: 'Teléfono', key: 'telefono', width: 20 },
          { header: 'Monto ($)', key: 'monto', width: 15 },
          { header: 'Estado', key: 'estado', width: 15 },
          { header: 'Motivo', key: 'motivo', width: 25 },
          { header: 'Tiene Foto', key: 'foto', width: 10 },
        ];

        pagos.forEach((p) => {
          sheet.addRow({
            id: p.id,
            fecha: p.createdAt.toLocaleString('es-AR'),
            nombre: p.user ? p.user.name : p.senderName,
            telefono: p.phoneNumber,
            monto: p.amount,
            estado: p.estadoPago ? 'PAGADO ✅' : 'PENDIENTE ❌',
            motivo: p.description || 'Sin descripción',
            foto: p.proofPath ? 'Sí' : 'No',
          });
        });

        sheet.getRow(1).font = { bold: true };

        // --- CORRECCIÓN AQUÍ ---
        // 1. Definimos la carpeta storage
        const storageDir = join(process.cwd(), 'storage');

        // 2. LA CREAMOS SI NO EXISTE (Esto faltaba)
        await mkdir(storageDir, { recursive: true });

        // 3. Ahora sí definimos la ruta del archivo y guardamos
        const tempFilePath = join(storageDir, 'reporte_pagos.xlsx');
        await workbook.xlsx.writeFile(tempFilePath);
        // -----------------------

        if (this.socket) {
          await this.socket.sendMessage(jid, {
            document: { url: tempFilePath },
            mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            fileName: 'Reporte_Pagos.xlsx',
            caption: '📊 Aquí tienes el reporte actualizado.',
          });
        }

        setTimeout(async () => {
          try { await unlink(tempFilePath); } catch (e) { }
        }, 5000);

      } catch (error) {
        this.logger.error('Error generando reporte', error);
        await this.sendMessage(jid, '❌ Error al generar el reporte.');
      }
    }

    // --- COMANDO 5: REGISTRAR PAGO ---
    if (cleanText.toLowerCase().startsWith('!pago')) {
      const amount = parseFloat(args[1]);

      if (isNaN(amount)) {
        await this.sendMessage(jid, '⚠️ Error: Indica el monto. Ej: *!pago 500*');
        return;
      }

      const user = await this.userRepo.findOneBy({ phoneNumber: senderJid });

      if (!user) {
        await this.sendMessage(jid, '⚠️ No estás registrado. Pide al admin que te de el !alta.');
        return;
      }

      let proofPath: string | null = null;
      if (fullMessage.message.imageMessage) {
        try {
          const buffer = await downloadMediaMessage(fullMessage, 'buffer', {});
          const uploadDir = join(process.cwd(), 'storage', 'comprobantes');
          await mkdir(uploadDir, { recursive: true });
          const fileName = `${Date.now()}_${user.id}.jpg`;
          proofPath = join(uploadDir, fileName);

          if (proofPath) {
            await writeFile(proofPath, buffer);
            this.logger.log(`Comprobante guardado en: ${proofPath}`);
          }
        } catch (error) {
          this.logger.error('Error al descargar imagen', error);
          await this.sendMessage(jid, '⚠️ Error guardando la foto, pero procesando pago...');
        }
      }

      const deudaPendiente = await this.paymentRepo.findOne({
        where: {
          user: { id: user.id },
          estadoPago: false,
        },
        order: { createdAt: 'DESC' },
      });

      if (deudaPendiente) {
        deudaPendiente.estadoPago = true;
        // Usamos nullish coalescing (??) para evitar error si proofPath es null
        deudaPendiente.proofPath = proofPath! ?? undefined;

        await this.paymentRepo.save(deudaPendiente);
        await this.sendMessage(jid, `✅ *Pago Registrado*\n\nDeuda de: "${deudaPendiente.description}" saldada.\nGracias ${user.name}!`);
        this.logger.log(`Deuda saldada por ${user.name}`);
      } else {
        const nuevoPago = this.paymentRepo.create({
          phoneNumber: senderJid,
          senderName: user.name,
          amount: amount,
          user: user,
          estadoPago: true,
          description: 'Pago Voluntario / Extra',
          proofPath: proofPath ?? undefined,
        });

        await this.paymentRepo.save(nuevoPago);
        await this.sendMessage(jid, `✅ *Pago Recibido*\n\nNo tenías deudas pendientes, se registró como saldo a favor.\nMonto: $${amount}`);
      }
    }
  }

  async sendMessage(jid: string, text: string) {
    if (this.socket) {
      await this.socket.sendMessage(jid, { text });
    }
  }
}