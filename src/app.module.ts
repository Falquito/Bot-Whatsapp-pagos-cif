import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm'; // 1. Importar TypeORM
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { WhatsappModule } from './whatsapp/whatsapp.module';
import { Payment } from './entities/payment.entity';
import { User } from './entities/user.entity';

@Module({
  imports: [
    // 2. Aquí va la configuración de tu base de datos
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: 'localhost',
      port: 5432,
      username: 'joel', // Cambia esto
      password: '123', // Cambia esto
      database: 'whatsapp_bot_db', // Cambia esto
      entities: [Payment, User], // O usa [__dirname + '/**/*.entity{.ts,.js}']
      synchronize: true, // Solo para desarrollo (crea las tablas auto)
    }),

    // 3. Los módulos se importan AQUÍ, no en providers
    WhatsappModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
