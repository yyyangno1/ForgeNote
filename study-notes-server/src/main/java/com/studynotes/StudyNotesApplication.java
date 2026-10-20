package com.studynotes;

import org.mybatis.spring.annotation.MapperScan;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
@MapperScan("com.studynotes.mapper")
public class StudyNotesApplication {
    public static void main(String[] args) {
        SpringApplication.run(StudyNotesApplication.class, args);
        System.out.println("\n========================================");
        System.out.println("  每日学习记录记事本 - 后端服务启动成功！");
        System.out.println("  接口地址: http://localhost:8080/api");
        System.out.println("  接口文档: http://localhost:8080/doc.html");
        System.out.println("  H2控制台: http://localhost:8080/h2-console");
        System.out.println("========================================\n");
    }
}
